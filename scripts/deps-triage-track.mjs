import {writeReport} from './deps-triage-report.mjs';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dependencyProof } from './deps-triage-verify.mjs';
import { fetchBase, finishRunWorktree, safeGit } from './deps-triage-worktree.mjs';
import { reconcileRunWorkers } from './deps-triage-recovery.mjs';

const terminal = new Set(['integrated-unchanged', 'integrated-modified', 'superseded']);
const sha = /^[a-f0-9]{40}$/u;
const week = 7 * 86400_000;
const applied = run => (run.outcomes ?? []).filter(row => ['applied', 'applied-with-fix'].includes(row.outcome));

async function entry(path) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function ancestor(git, commit, tip) {
  try { await git('merge-base', '--is-ancestor', commit, tip); return true; }
  catch (error) { if (error.code === 1) return false; throw error; }
}

function paths(output) {
  return new Set(output.split('\0').filter(Boolean));
}

async function integrationProof(git, run, head) {
  const { baseSha, candidateSha } = run;
  if (!sha.test(baseSha) || !sha.test(candidateSha) || candidateSha === baseSha ||
      !await ancestor(git, baseSha, candidateSha) || !await ancestor(git, baseSha, head)) {
    throw new Error('Could not establish common candidate and integration history');
  }
  if (await ancestor(git, candidateSha, head)) return { state: 'integrated-unchanged', reason: 'Candidate is an ancestor' };
  if (head === baseSha) return null;
  const lines = (await git('cherry', head, candidateSha, baseSha)).split('\n').filter(Boolean);
  const patches = new Map(lines.map(line => { const [sign, id] = line.split(' '); return [id, sign]; }));
  const commits = (await git('rev-list', baseSha + '..' + candidateSha, '--')).split('\n').filter(Boolean);
  const matched = new Set();
  for (const id of commits) {
    if (patches.get(id) === '-' || (!patches.has(id) && await ancestor(git, id, head))) matched.add(id);
  }
  if (commits.length && matched.size === commits.length) return { state: 'integrated-unchanged', reason: 'Every candidate commit is present or patch-equivalent' };
  const diff = (from, to) => git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', from, to, '--');
  const changed = paths(await diff(baseSha, candidateSha));
  const differs = paths(await diff(candidateSha, head));
  if (changed.size && [...changed].every(path => !differs.has(path))) return { state: 'integrated-unchanged', reason: 'All candidate-changed paths match the integration tree' };

  const outcomes = applied(run);
  const byKey = new Map(run.updates.map(u => [u.key, u]));
  const verifiedPins = new Map((run.verifiedInputs ?? []).filter(u => sha.test(u.targetSha)).map(u => [u.key, u.targetSha]));
  const prove = dependencyProof(git, update => {
    if (!verifiedPins.has(update.key)) throw new Error('Unrecorded action pin');
    return verifiedPins.get(update.key);
  });
  for (const { key, commits: attributed } of outcomes) {
    const update = byKey.get(key);
    if (!update) continue;
    const candidate = new Set();
    let shared = false;
    try {
      for (const id of attributed) {
        if (matched.has(id) && await prove(update, id + '^', id)) {
          return { state: 'integrated-modified', reason: 'Integrated dependency-changing commit for ' + key };
        }
      }
      await prove(update, baseSha, candidateSha, (...match) => candidate.add(JSON.stringify(match)));
      await prove(update, baseSha, head, (...match) => { if (candidate.has(JSON.stringify(match))) shared = true; });
    } catch (error) {
      // A newer action tag or a pin without captured provenance is ambiguous.
      if (!/Unrecorded action pin|Action pin differs|full action SHA became/.test(error.message)) throw error;
      continue;
    }
    if (shared) return { state: 'integrated-modified', reason: 'Matching dependency resolution at the same path and location for ' + key };
  }
  return null;
}

async function localIntegrationTip(git, branch) {
  try { return await git('rev-parse', '--verify', '--quiet', 'refs/heads/' + branch + '^{commit}'); }
  catch (error) { if (error.code === 1) return null; throw error; }
}

async function available(run, git) {
  if (!run.creation || run.cleanup?.status === 'removed' || terminal.has(run.tracking?.state)) return false;
  const info = await entry(run.creation.path);
  if (!info?.isDirectory() || info.dev + ':' + info.ino !== run.creation.pathIdentity) return false;
  const metadata = await entry(run.creation.gitDir);
  if (!metadata?.isDirectory() || metadata.dev + ':' + metadata.ino !== run.creation.gitDirIdentity) return false;
  const dotGit = join(run.creation.path, '.git');
  if (!(await entry(dotGit))?.isFile() || (await readFile(dotGit, 'utf8')).trimEnd() !== 'gitdir: ' + run.creation.gitDir) return false;
  const actual = await git('for-each-ref', '--format=%(refname) %(objectname)', '--', 'refs/heads/' + run.branch);
  if (actual !== 'refs/heads/' + run.branch + ' ' + run.candidateSha) return false;
  const local = await safeGit(run.creation.path);
  return await local('symbolic-ref', 'HEAD') === 'refs/heads/' + run.branch &&
    !(await local('status', '--porcelain=v1', '-z', '--ignored', '--untracked-files=all', '--ignore-submodules=none'));
}

async function replacement(run, candidates, git, cache) {
  const keys = applied(run).map(o => o.key);
  if (!keys.length) return;
  for (const candidate of candidates) {
    if (candidate.repository !== run.repository || candidate.class !== run.class ||
        candidate.creation?.checkout !== run.creation?.checkout || candidate.creation?.integrationBranch !== run.creation?.integrationBranch ||
        Date.parse(candidate.createdAt) <= Date.parse(run.createdAt)) continue;
    const covered = new Set(applied(candidate).map(o => o.key));
    if (!keys.every(key => covered.has(key))) continue;
    if (!cache.has(candidate.runId)) cache.set(candidate.runId, await available(candidate, git));
    if (cache.get(candidate.runId)) return candidate.runId;
  }
}

async function cleanup(ledger, run, git) {
  await reconcileRunWorkers(ledger, run);
  if (!run.creation) return { status: 'retained', reason: 'Missing creation receipt' };
  if (!await entry(run.creation.path)) {
    const ref = 'refs/heads/' + run.branch;
    const branch = await git('for-each-ref', '--format=%(refname)', '--', ref);
    const registered = (await git('worktree', 'list', '--porcelain', '-z')).split('\0');
    if (!branch && !registered.includes('worktree ' + run.creation.path) && !registered.includes('branch ' + ref) &&
        !await entry(run.creation.gitDir)) {
      return { status: 'removed', reason: 'Confirmed worktree, registration, Git metadata and branch absent after cleanup' };
    }
    return { status: 'retained', reason: 'Worktree absent with a remaining branch, registration or Git metadata; ownership requires review' };
  }
  return finishRunWorktree(run.creation, {
    candidateSha: run.candidateSha, expectedTip: run.candidateSha,
    allowUnintegrated: run.tracking.state !== 'integrated-modified',
  });
}

export async function trackCandidates({ config, ledger, now = () => new Date() }) {
  ledger.assertLocked();
  const date = new Date(typeof now === 'function' ? now() : now);
  const at = date.toISOString();
  const repositories = new Map(config.repositories.map(repo => [repo.slug, repo]));
  const runs = (await ledger.listRuns()).filter(run => run.state === 'candidate-ready')
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const contexts = new Map(), availability = new Map(), summary = [];
  for (const run of runs) {
    const frozen = terminal.has(run.tracking?.state);
    if (frozen && run.cleanup?.status === 'removed') {
      if (run.reportPending) {
        await writeReport(ledger.runDir(run.runId),run);
        await ledger.updateRun(run.runId,{reportPending:false});
      }
      continue;
    }
    try {
      const repo = repositories.get(run.repository);
      if (!repo || repo.status === 'blocked(checkout)' || repo.checkout !== run.creation?.checkout || repo.integrationBranch !== run.creation?.integrationBranch) {
        throw new Error('Configured checkout or integration branch is unavailable or differs from the creation receipt');
      }
      if (!contexts.has(repo.slug)) contexts.set(repo.slug, { git: await safeGit(repo.checkout) });
      const ctx = contexts.get(repo.slug);
      if (!frozen) {
        ctx.head ??= fetchBase(repo);
        const head = await ctx.head;
        let tracking = await integrationProof(ctx.git, run, head);
        if (!tracking) {
          ctx.localTip ??= localIntegrationTip(ctx.git,repo.integrationBranch);
          const tip = await ctx.localTip;
          if (tip && tip !== head && await ancestor(ctx.git,run.baseSha,tip)) {
            const local = await integrationProof(ctx.git,run,tip);
            if (local) tracking = {state:'awaiting-push',reason:local.reason,localIntegrationSha:tip};
          }
        }
        if (!tracking) {
          const newer = await replacement(run, runs, ctx.git, availability);
          if (newer) tracking = { state: 'superseded', reason: 'Newer verified candidate covers every applied update', supersededBy: newer };
          else if (date.getTime() - Date.parse(run.createdAt) > week) tracking = { state: 'stale', reason: 'Open for more than seven days' };
          else tracking = { state: 'candidate-ready', reason: 'Awaiting integration evidence' };
        }
        if (tracking.state === 'stale') tracking.ageDays = Math.floor((date.getTime() - Date.parse(run.createdAt))/86_400_000);
        tracking.integrationSha = head;
        tracking.at = run.tracking?.state === tracking.state ? run.tracking.at : at;
        if (JSON.stringify(run.tracking) !== JSON.stringify(tracking)) await ledger.updateRun(run.runId, { tracking,reportPending:true });
        run.tracking = tracking;
      }
      if (terminal.has(run.tracking.state) && run.cleanup?.status !== 'removed') {
        run.cleanup = await cleanup(ledger, run, ctx.git);
        await ledger.updateRun(run.runId, { cleanup: run.cleanup,reportPending:true });
      }
      summary.push({ repository: run.repository, runId: run.runId, ...run.tracking, cleanup: run.cleanup });
    } catch (error) {
      const issue = { state: 'blocked(tracking)', at, reason: error.message };
      if (!terminal.has(run.tracking?.state)) await ledger.updateRun(run.runId, { tracking: issue,reportPending:true });
      else await ledger.updateRun(run.runId, { cleanup: { status: 'retained', reason: error.message },reportPending:true });
      summary.push({ repository: run.repository, runId: run.runId, ...issue });
    }
    const updated = await ledger.getRun(run.runId);
    if (updated.reportPending) {
      await writeReport(ledger.runDir(run.runId),updated);
      await ledger.updateRun(run.runId,{reportPending:false});
    }
  }
  return summary;
}
