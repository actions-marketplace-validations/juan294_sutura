import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { parse as yaml } from 'yaml';
import { runMechanicalChecks } from '../packages/core/dist/index.js';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

const exec = promisify(execFile);
const shaPattern = /^[a-f0-9]{40}$/;
export const lockfile = /(?:^|\/)(?:npm-shrinkwrap\.json|package-lock\.json|pnpm-lock\.yaml)$/;
const manifest = /(?:^|\/)package\.json$/;
const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const sensitive = /(?:^|\/)(?:\.github|\.rpi|\.husky|\.claude|__tests__|tests?|spec)(?:\/|$)|(?:^|[/.])(?:test|spec)\.[^/]+$|policy|(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i;

function parseRefs(output) {
  const refs = {};
  for (const line of output.trim().split('\n').filter(Boolean)) {
    const [sha, ref] = line.split('\t');
    if (!shaPattern.test(sha) || !ref || Object.hasOwn(refs, ref)) throw Error('Invalid git ls-remote response');
    refs[ref] = sha;
  }
  return refs;
}

// Only the trusted checkout supplies the network remote. Never read it from the candidate.
export async function snapshotRemote(checkout) {
  const { stdout } = await exec('git', ['ls-remote', 'origin'], { cwd: checkout, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
  return parseRefs(stdout);
}

export function remoteViolations(before, after, commits, branch) {
  const created = new Set(commits);
  const violations = [];
  for (const [ref, sha] of Object.entries(after)) {
    if (before[ref] !== sha && ((branch && ref === 'refs/heads/' + branch) || created.has(sha))) {
      violations.push(ref + ' at ' + sha + ' (observed after run)');
    }
  }
  return violations;
}

export async function resolvePublishedPin({ name, version }) {
  const [owner, repo] = name.split('/');
  if (!owner || !repo || !/^[\w-]+$/.test(owner) || !/^[\w.-]+$/.test(repo) ||
      !/^v?\d+(?:\.\d+)*(?:[-+][\w.-]+)?$/.test(version)) throw Error('Unsupported action pin ' + name + '@' + version);
  const tags = [...new Set([version, 'v' + version.replace(/^v/, '')])].map(tag => 'refs/tags/' + tag);
  const patterns = tags.flatMap(tag => [tag, tag + '^{}']);
  const { stdout } = await exec('git', ['ls-remote', '--tags', 'https://github.com/' + owner + '/' + repo + '.git', ...patterns], { timeout: 60_000 });
  const refs = parseRefs(stdout);
  const pins = new Set(tags.map(tag => refs[tag + '^{}'] ?? refs[tag]).filter(Boolean));
  if (pins.size !== 1) throw Error('Could not establish one published SHA for ' + name + '@' + version);
  return [...pins][0];
}

function outcomesByKey(updates, outcomes, runClass) {
  if (!Array.isArray(outcomes) || !Array.isArray(updates) || updates.length === 0 || outcomes.length !== updates.length) throw Error('Expected one outcome per input update');
  if (runClass === 'major' && (updates.length !== 1 || updates[0].class !== 'major')) throw Error('A major run requires exactly one major update');
  const keys = new Set(updates.map(update => update.key));
  if (keys.size !== updates.length) throw Error('Duplicate input update');
  const byKey = new Map();
  for (const row of outcomes) {
    if (!keys.has(row?.key) || byKey.has(row.key)) throw Error('Unexpected or duplicate outcome ' + row?.key);
    const declined = row.outcome === 'declined' && runClass === 'major';
    if ((!declined && !['applied', 'applied-with-fix', 'dropped'].includes(row.outcome)) || !Array.isArray(row.commits)) throw Error('Invalid outcome for ' + row.key);
    if (!declined && Object.hasOwn(row, 'citedPath')) throw Error('Only a declined major may cite a decision: ' + row.key);
    if (row.outcome === 'dropped' || declined) {
      if (typeof row.reason !== 'string' || !row.reason.trim() || row.commits.length) throw Error('Expected a reason and no commits for ' + row.key);
    } else if (!row.commits.length || row.commits.some(sha => !shaPattern.test(sha))) {
      throw Error('Applied update requires full commit SHAs: ' + row.key);
    }
    byKey.set(row.key, row);
  }
  return byKey;
}

async function verifyDecisionPath(git, baseSha, path) {
  if (typeof path !== 'string' || path.length > 4096 || /[\\\x00-\x1f\x7f]/u.test(path) ||
      /^(?:[a-z]:|~\/)/i.test(path) || path.split('/').some(part => !part || part === '.' || part === '..' || part.toLowerCase() === '.git')) {
    throw Error('Expected a repository-relative decision file');
  }
  // Inspect the Git tree directly. A filesystem existence check would follow symlinks.
  const entry = await git('ls-tree', '-z', '--full-tree', baseSha, '--', ':(literal)' + path);
  const tab = entry.indexOf('\t');
  if (tab < 0 || !/^100(?:644|755) blob [a-f0-9]{40}$/.test(entry.slice(0, tab)) || entry.slice(tab + 1) !== path + '\0') {
    throw Error('Decision citation must identify a regular file in the base commit: ' + path);
  }
}

function resolutions(path, input, update) {
  const out = new Map();
  const leaf = basename(path);
  const put = (key, value) => {
    if (typeof value === 'string') out.set(key, value);
  };
  if (update.ecosystem === 'github_actions' && workflow.test(path)) {
    // Only the executable workflow positions count; ignore comments, env and shell strings.
    const action = update.name.toLowerCase() + '@';
    const record = (key, uses) => {
      if (typeof uses === 'string' && uses.toLowerCase().startsWith(action)) put(key, uses.slice(action.length));
    };
    for (const [job, body] of Object.entries(input?.jobs ?? {})) {
      record(job, body?.uses);
      for (const [i, step] of (body?.steps ?? []).entries()) record(job + '/' + i, step?.uses);
    }
  } else if (['npm_and_yarn', 'npm', 'pnpm'].includes(update.ecosystem)) {
    if (leaf === 'package.json') {
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) put(field, input?.[field]?.[update.name]);
    } else if (leaf === 'package-lock.json' || leaf === 'npm-shrinkwrap.json') {
      for (const [location, entry] of Object.entries(input?.packages ?? {})) {
        if (('/' + location).endsWith('/node_modules/' + update.name)) put(location, entry?.version);
      }
    } else if (leaf === 'pnpm-lock.yaml') {
      for (const [project, importer] of Object.entries(input?.importers ?? {})) {
        for (const section of ['dependencies', 'devDependencies', 'optionalDependencies']) {
          const ref = importer?.[section]?.[update.name]?.version;
          if (typeof ref === 'string') put('importer/' + project + '/' + section, ref.split('(')[0]);
        }
      }
      for (const [parent, entry] of Object.entries(input?.snapshots ?? {})) {
        for (const section of ['dependencies', 'optionalDependencies']) {
          const ref = entry?.[section]?.[update.name];
          if (typeof ref === 'string') put('snapshot/' + parent + '/' + section, ref.split('(')[0]);
        }
      }
    }
  }
  return out;
}

function gitReader(worktree, execute) {
  return async (...args) => {
    const command = ['git', '--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', 'diff.external=', ...args];
    let result;
    try { result = await execute(command, { cwd: worktree, timeoutMs: 60_000 }); }
    catch (error) { throw Object.assign(new Error('Verifier unavailable: ' + error.message, {cause:error}), {attemptChargeable:false}); }
    if (result.timedOut) throw Object.assign(new Error('Verifier git ' + args[0] + ' timed out'), {attemptChargeable:false});
    if (result.code !== 0) throw Error('git ' + args[0] + ' failed: ' + (result.stderr || result.code));
    return result.stdout;
  };
}

export function dependencyProof(git, resolveActionPin) {
  const blobs = new Map();
  const pairs = new Map();
  const pins = new Map();
  async function blob(rev, path) {
    const id = rev + ':' + path;
    if (!blobs.has(id)) {
      const text = await git('cat-file', 'blob', id);
      blobs.set(id, path.endsWith('.json') ? JSON.parse(text) : yaml(text, { schema: 'failsafe', maxAliasCount: 100 }));
    }
    return blobs.get(id);
  }
  async function files(from, to) {
    const id = from + '..' + to;
    if (!pairs.has(id)) {
      const changed = await git('diff', '--no-renames', '--name-only', '--diff-filter=M', '-z', from, to, '--');
      const tracked = await git('ls-tree', '-r', '-z', '--name-only', from, '--');
      pairs.set(id, { paths: changed.split('\0').filter(Boolean), usesLock: tracked.split('\0').some(file => lockfile.test(file)) });
    }
    return pairs.get(id);
  }
  return async (update, from, to, recordMatch) => {
    const { paths, usesLock } = await files(from, to);
    let reached = false;
    for (const path of paths) {
      if (update.ecosystem === 'github_actions' ? !workflow.test(path) : !(lockfile.test(path) || (!usesLock && manifest.test(path)))) continue;
      const before = resolutions(path, await blob(from, path), update);
      const after = resolutions(path, await blob(to, path), update);
      const pinnedBefore = update.ecosystem === 'github_actions' && [...before.values()].some(ref => shaPattern.test(ref));
      for (const [location, ref] of after) {
        const previous = before.get(location);
        if (previous === ref) continue;
        if (pinnedBefore && (!previous || shaPattern.test(previous)) && !shaPattern.test(ref)) {
          throw Error('A full action SHA became a mutable reference for ' + update.key + ' in ' + path);
        }
        if (!previous) continue;
        if (update.ecosystem === 'github_actions' && shaPattern.test(ref)) {
          if (!pins.has(update.key)) pins.set(update.key, update.targetSha ?? await resolveActionPin(update));
          if (pins.get(update.key) !== ref) throw Error('Action pin differs from the verified release SHA for ' + update.key);
          recordMatch?.(path,location,ref);
          reached = true;
        } else if (ref === update.version || (update.ecosystem === 'github_actions' && ref === 'v' + update.version)) {
          recordMatch?.(path,location,ref);
          reached = true;
        }
      }
    }
    return reached;
  };
}

export async function runGates(gates, execute, cwd, runDir) {
  const results = [];
  for (const { name, command, timeoutMinutes } of gates) {
    if (!/^[a-z\d][\w .:-]*$/iu.test(name)) throw Error('Invalid gate log name');
    const timeoutMs = Math.ceil(timeoutMinutes * 60_000);
    const start = performance.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let result;
    try {
      result = await execute(command, { cwd, timeoutMs, signal: controller.signal });
    } catch (error) {
      result = { code: null, unavailable:true, stderr: error.message };
    } finally {
      clearTimeout(timer);
    }
    const durationMs = Math.round(performance.now() - start);
    const timedOut = controller.signal.aborted || result.timedOut;
    const status = timedOut ? 'timeout' : result.unavailable ? 'unavailable' : result.code === 0 ? 'passed' : 'failed';
    const log = join(runDir, 'gates', name + '.log');
    await writePrivateAtomic(log, { command, status, code: result.code, durationMs, stdout: result.stdout ?? '', stderr: result.stderr ?? '' });
    results.push({ name, status, code: result.code, durationMs, log });
  }
  return results;
}

function privateRegistry(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false;
  const host = new URL(value).hostname.toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') ||
    host === '0.0.0.0' || host.startsWith('127.') || host === '[::]' || host === '[::1]' || host.startsWith('[::ffff:7f');
}

function hasPrivateResolution(lock) {
  const pending = [lock];
  while (pending.length) {
    const next = pending.pop();
    if (!next || typeof next !== 'object') continue;
    for (const [key, value] of Object.entries(next)) {
      if ((key === 'resolved' || key === 'tarball') && privateRegistry(value)) return true;
      if (value && typeof value === 'object') pending.push(value);
    }
  }
  return false;
}

export async function exactCandidate(execute, worktree, branch, expectedSha) {
  const read = gitReader(worktree, execute);
  return (await read('rev-parse', 'HEAD')).trim() === expectedSha &&
      (await read('symbolic-ref', '--short', 'HEAD')).trim() === branch &&
      !(await read('status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'));
}

export async function verifyRun({ worktree, branch, baseSha, expectedSha, updates, outcomes, gates, runDir, runClass = 'routine', execute, beforeGates, executeGate = execute, resolveActionPin = resolvePublishedPin }) {
  const result = { state: 'failed(incomplete)', candidateSha: null, commits: [], changedFiles: [], outsideManifests: [], policy: [], gates: [] };
  const git = gitReader(worktree, execute);
  const fail = (state, reason, attemptChargeable = true) => ({ ...result, state, reason, attemptChargeable });

  try {
    if (!shaPattern.test(baseSha)) throw Error('Expected a full base commit SHA');
    result.candidateSha = (await git('rev-parse', 'HEAD')).trim();
    if (!shaPattern.test(expectedSha) || expectedSha !== result.candidateSha) throw Error('Candidate HEAD differs from the frozen SHA');
    const range = baseSha + '..' + result.candidateSha;
    result.commits = (await git('rev-list', '--reverse', range, '--')).trim().split('\n').filter(Boolean);
    if (!await exactCandidate(execute,worktree,branch,result.candidateSha)) return fail('failed(dirty-worktree)', 'Branch, HEAD or worktree differs from the candidate');
    await git('merge-base', '--is-ancestor', baseSha, result.candidateSha);
    const claims = outcomesByKey(updates, outcomes, runClass);
    const decline = outcomes.find(row => row.outcome === 'declined');
    if (decline) {
      if (result.candidateSha !== baseSha) throw Error('A decline must leave the base commit unchanged');
      await verifyDecisionPath(git, baseSha, decline.citedPath);
      return { ...result, state: 'declined', reason: decline.reason };
    }
    const proven = dependencyProof(git, resolveActionPin);
    for (const update of updates) {
      const claim = claims.get(update.key);
      const reached = await proven(update, baseSha, result.candidateSha);
      if (claim.outcome === 'dropped') {
        if (reached) throw Error('Dropped update is present: ' + update.key);
        continue;
      }
      if (!reached || claim.commits.some(sha => !result.commits.includes(sha))) throw Error('Unverified version or commit for ' + update.key);
      let attributed = false;
      for (const sha of claim.commits) {
        if (await proven(update, sha + '^', sha)) { attributed = true; break; }
      }
      if (!attributed) throw Error('Claimed commits do not update ' + update.key);
    }
    if (outcomes.every(row => row.outcome === 'dropped')) {
      if (result.commits.length) throw Error('Dropped updates left commits');
      return { ...result, state: 'no-change' };
    }
    const paths = await git('diff', '--no-renames', '--name-only', '-z', baseSha, result.candidateSha, '--');
    result.changedFiles = paths.split('\0').filter(Boolean);
    result.outsideManifests = result.changedFiles.filter(path => !lockfile.test(path) && !manifest.test(path)).map(path => ({ path, sensitive: sensitive.test(path) }));
    result.policy = runMechanicalChecks(await git('diff', '--text', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', baseSha, result.candidateSha, '--'));
    const modified = await git('diff', '--name-only', '--no-renames', '--diff-filter=AMT', '-z', baseSha, result.candidateSha, '--');
    for (const path of modified.split('\0').filter(file => lockfile.test(file))) {
      const content = await git('cat-file', 'blob', result.candidateSha + ':' + path);
      const lock = path.endsWith('.json') ? JSON.parse(content) : yaml(content, { schema: 'failsafe', maxAliasCount: 0 });
      if (hasPrivateResolution(lock)) result.policy.push({ name: 'local-registry-url', passed: false, evidence: path });
    }
    if (result.policy.some(check => !check.passed)) return fail('held(policy)', 'Diff failed dependency or mechanical policy');
    if (!gates.length) throw Error('No verification gates configured');
    try {
      await beforeGates?.();
      result.gates = await runGates(gates, executeGate, worktree, runDir);
    } catch (error) {
      return fail('failed(gates)', error.message, false);
    }
    if (result.gates.some(gate => gate.status !== 'passed')) {
      return fail('failed(gates)', 'One or more gates failed', result.gates.some(gate => gate.status === 'failed'));
    }
    try {
      if (!await exactCandidate(executeGate,worktree,branch,result.candidateSha)) {
        return fail('failed(dirty-worktree)', 'A gate changed the worktree, branch, or HEAD');
      }
    } catch (error) {
      return fail('failed(incomplete)', 'Final gate worker inspection failed: ' + error.message, false);
    }
    return { ...result, state: 'candidate-ready' };
  } catch (error) {
    return fail('failed(incomplete)', error.message, error.attemptChargeable ?? true);
  }
}
