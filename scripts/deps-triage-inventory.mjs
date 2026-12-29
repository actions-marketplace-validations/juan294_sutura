import { parse } from 'yaml';

const openPullsQuery = `query OpenPullRequests($owner: String!, $name: String!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, after: $cursor, orderBy: {field: CREATED_AT, direction: ASC}) {
      nodes { author { __typename login } number title headRefName headRefOid createdAt }
      pageInfo { endCursor hasNextPage }
    }
  }
}`;
const commitQuery = `query HeadChecks($owner: String!, $name: String!, $oid: GitObjectID!, $cursor: String) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit {
        oid message
        statusCheckRollup {
          contexts(first: 100, after: $cursor) {
            nodes { __typename ... on CheckRun { name status conclusion } ... on StatusContext { context state } }
            pageInfo { endCursor hasNextPage }
          }
        }
      }
    }
  }
}`;

const updateClasses = new Map([
  ['version-update:semver-patch', 'routine'],
  ['version-update:semver-minor', 'routine'],
  ['version-update:semver-major', 'major']
]);

function unknown() {
  return { name: null, version: null, class: 'unclassified', dependencyType: null, updateType: null, group: null };
}

const bumpTypes = ['version-update:semver-major', 'version-update:semver-minor', 'version-update:semver-patch'];
// Up to three numeric components, kept as written. Versions agree on the components both sides wrote: 5 and 5.0.1 agree.
const versionParts = value => /^v?(\d+(?:\.\d+){0,2})$/.exec(value)?.[1].split('.').map(BigInt);
const agrees = (a, b) => a.slice(0, b.length).every((part, i) => part === b[i]);
const append = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value); };

// The first component that increased names the bump. A decrease or an unreadable version has no type.
function bumpType(from, to) {
  const before = versionParts(from);
  const after = versionParts(to);
  if (!before || !after) return null;
  const changed = bumpTypes.findIndex((_, i) => (before[i] ?? 0n) !== (after[i] ?? 0n));
  return changed >= 0 && (after[changed] ?? 0n) > (before[changed] ?? 0n) ? bumpTypes[changed] : null;
}

function titleBump(title) {
  const match = /^(?:[\w-]+(?:\([\w/-]+\))?!?:\s*)?bump ([\w@./+-]+) from (\S+) to (\S+)(?: (?:in|across) .+)?$/i.exec(title);
  return match ? { name: match[1], from: match[2], version: match[3] } : null;
}

function fromTitle(title) {
  const bump = titleBump(title);
  if (!bump) return unknown();
  return { ...unknown(), name: bump.name, version: bump.version, class: updateClasses.get(bumpType(bump.from, bump.version)) ?? 'unclassified' };
}

// Dependabot rewrites the title and body when it refreshes a pull request. Its metadata can keep the first version.
function statedBumps(message, title) {
  const stated = new Map();
  const add = (name, from, version) => append(stated, name, { from, version, parts: versionParts(version) });
  // The name and link classes exclude every line break, so a failed match cannot rescan later lines.
  for (const [, name, from, version] of message.matchAll(/^Updates `([^`\s]+)` from (\S+) to (\S+)[ \t]*\r?$/gm)) add(name, from, version);
  for (const [, name, from, version] of message.matchAll(/^Bumps \[([^\]\s]+)\]\([^)\s]*\) from (\S+) to (\S+?)\.?[ \t]*\r?$/gm)) add(name, from, version);
  const bump = titleBump(title);
  if (bump) add(bump.name, bump.from, bump.version);
  return stated;
}

// Settles one metadata entry against the statements for the same dependency. Only numeric versions can show
// which side is current. An update that the evidence cannot settle stays unclassified.
function reconcile(update, bumps = [], recordedVersions = []) {
  const recorded = versionParts(update.version);
  if (!recorded || !bumps.length || bumps.some(bump => !bump.parts)) return update;
  const types = list => list.map(bump => bumpType(bump.from, bump.version));
  const unsettled = { ...update, class: 'unclassified' };
  const confirming = bumps.filter(bump => agrees(bump.parts, recorded));
  if (confirming.length) return update.class === 'routine' && types(confirming).includes(bumpTypes[0]) ? unsettled : update;
  const fresh = bumps.filter(bump => !recordedVersions.some(parts => agrees(bump.parts, parts)));
  if (!fresh.length) return update;
  const [target] = fresh;
  if (target.parts.length < recorded.length || fresh.some(bump => bump.version !== target.version)) return unsettled;
  const stated = types(fresh);
  const updateType = stated.includes(null) ? null : bumpTypes.find(type => stated.includes(type));
  const derived = updateClasses.get(updateType) ?? 'unclassified';
  if (update.class === 'major' && derived !== 'major') return unsettled;
  return { ...update, version: target.version.replace(/^v/, ''), class: derived, updateType, metadataVersion: update.version };
}

export function parseUpdatedDependencies(message, title = '') {
  const fallback = fromTitle(title);
  const block = /^updated-dependencies:[ \t]*\r?$[\s\S]*?^\.\.\.[ \t]*\r?$/m.exec(message);
  if (!block) return [/^updated-dependencies:/m.test(message) ? unknown() : fallback];
  let entries;
  try {
    entries = parse(block[0], { schema: 'failsafe', maxAliasCount: 0 })['updated-dependencies'];
  } catch {
    return [unknown()];
  }
  if (!Array.isArray(entries) || !entries.length) return [unknown()];
  const stated = statedBumps(message, entries.length === 1 ? title : '');
  const recorded = new Map();
  for (const entry of entries) {
    const parts = versionParts(entry?.['dependency-version']);
    if (parts) append(recorded, entry['dependency-name'], parts);
  }
  return entries.map(entry => {
    const name = entry?.['dependency-name'];
    const version = entry?.['dependency-version'];
    if (typeof name !== 'string' || !name.trim() || typeof version !== 'string' || !version.trim()) return unknown();
    const updateType = entry['update-type'] ?? null;
    const matchesTitle = entries.length === 1 && !updateType && name === fallback.name && version === fallback.version;
    return reconcile({
      name, version, class: updateClasses.get(updateType) ?? (matchesTitle ? fallback.class : 'unclassified'),
      dependencyType: entry['dependency-type'] ?? null, updateType, group: entry['dependency-group'] ?? null
    }, stated.get(name), recorded.get(name));
  });
}

// Use separate cursors for the open PR connection and each immutable head's checks.
async function* pages(gh, slug, query, fields, connection) {
  const [owner, name] = slug.split('/');
  const args = ['api', 'graphql', '--hostname', 'github.com', '-f', 'query=' + query, '-f', 'owner=' + owner, '-f', 'name=' + name, ...fields];
  const seen = new Set();
  let cursor;
  do {
    const response = JSON.parse(await gh(cursor ? [...args, '-f', 'cursor=' + cursor] : args));
    if (response.errors?.length) throw Error(response.errors.map(e => e.message).join(', '));
    if (!response.data?.repository) throw Error('GitHub returned no repository for ' + slug);
    const page = connection(response.data.repository);
    if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') throw Error('Incomplete GitHub pagination response for ' + slug);
    yield page.nodes;
    if (!page.pageInfo.hasNextPage) break;
    cursor = page.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) throw Error('Invalid GitHub pagination cursor for ' + slug);
    seen.add(cursor);
  } while (true);
}

async function fetchPulls(slug, gh) {
  const pulls = new Map();
  for await (const nodes of pages(gh, slug, openPullsQuery, [], repo => repo.pullRequests)) {
    for (const pr of nodes) {
      if (pr?.author?.__typename === 'Bot' && pr.author.login === 'dependabot') {
        if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || !/^[a-f0-9]{40}$/.test(pr.headRefOid) ||
            typeof pr.headRefName !== 'string' || typeof pr.title !== 'string') throw Error('Invalid Dependabot PR metadata in ' + slug);
        pulls.set(pr.number, pr);
      }
    }
  }
  return [...pulls.values()];
}

const badChecks = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STALE', 'STARTUP_FAILURE']);
const goodChecks = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);

async function fetchHead(slug, sha, gh) {
  let message;
  let pending = false;
  let count = 0;
  const failures = new Set();
  const connection = repo => {
    const commit = repo.object;
    if (commit?.oid !== sha || typeof commit.message !== 'string' || !Object.hasOwn(commit, 'statusCheckRollup')) {
      throw Error('GitHub returned incomplete head commit ' + sha);
    }
    message = commit.message;
    return commit.statusCheckRollup === null ? { nodes: [], pageInfo: { hasNextPage: false } } : commit.statusCheckRollup.contexts;
  };
  for await (const nodes of pages(gh, slug, commitQuery, ['-f', 'oid=' + sha], connection)) {
    for (const check of nodes) {
      count++;
      const isRun = check.__typename === 'CheckRun';
      const state = isRun ? (check.status === 'COMPLETED' ? check.conclusion : check.status) : check.state;
      if (badChecks.has(state)) failures.add((isRun ? check.name : check.context) || 'unnamed check');
      else if (!goodChecks.has(state)) pending = true;
    }
  }
  const checkState = failures.size ? 'red' : pending || !count ? 'pending' : 'green';
  return { message, checkState, failingChecks: [...failures] };
}

export async function buildInventory(repo, gh, now, minAgeDays) {
  const observedAt = new Date(now).toISOString();
  const inventory = { repository: repo.slug, status: 'ok', observedAt, pullRequests: [], updates: [] };
  try {
    const updates = new Map();
    const heads = new Map();
    for (const { number, title, createdAt, headRefName, headRefOid } of await fetchPulls(repo.slug, gh)) {
      if (!Number.isFinite(Date.parse(createdAt))) throw Error('Invalid createdAt for PR #' + number);
      const eligibleAt = new Date(Date.parse(createdAt) + minAgeDays * 86400000).toISOString();
      const cooling = eligibleAt > observedAt;
      if (!heads.has(headRefOid)) heads.set(headRefOid, await fetchHead(repo.slug, headRefOid, gh));
      const { message, checkState, failingChecks } = heads.get(headRefOid);
      const ecosystem = /^dependabot\/([a-z0-9_-]+)\/.+/.exec(headRefName)?.[1] ?? null;
      const updateKeys = new Set();
      for (const [index, parsed] of parseUpdatedDependencies(message, title).entries()) {
        const key = ecosystem && parsed.name && parsed.version ? ecosystem + ':' + parsed.name + '@' + parsed.version : 'unclassified:pr-' + number + '-' + index;
        const classification = ecosystem ? parsed.class : 'unclassified';
        const prior = updates.get(key);
        if (!prior) {
          updates.set(key, { ...parsed, class: classification, ecosystem, key, pullRequests: [number], eligibleAt, cooling });
        } else {
          if (!updateKeys.has(key)) prior.pullRequests.push(number);
          if (eligibleAt > prior.eligibleAt) Object.assign(prior, { eligibleAt, cooling });
          if (prior.class !== classification) prior.class = 'unclassified';
        }
        updateKeys.add(key);
      }
      inventory.pullRequests.push({ number, title, createdAt, headRefOid, headRefName, checkState, failingChecks, eligibleAt, cooling, updateKeys: [...updateKeys] });
    }
    inventory.updates = [...updates.values()];
    return inventory;
  } catch (error) {
    return { ...inventory, status: 'blocked(inventory)', reason: error.message, pullRequests: [], updates: [] };
  }
}

export async function repositoryInventory(repo,gh,now,minAgeDays) {
  if (repo.status === 'blocked(checkout)') {
    return {repository:repo.slug,status:repo.status,reason:repo.reason,observedAt:now.toISOString(),updates:[],pullRequests:[]};
  }
  return buildInventory(repo,gh,now,minAgeDays);
}
