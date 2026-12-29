import { execFile } from 'node:child_process';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { closeRecordedWorker } from './deps-triage-worker.mjs';

const exec = promisify(execFile);
const activeStates = new Set(['planned', 'worktree-created', 'engine-running', 'verifying']);

async function inspectHost(run) {
  // A full creation receipt belongs to finishRunWorktree. An intention alone
  // grants no deletion authority, even when both path and ref match exactly.
  if (run.creation?.pathIdentity && run.creation?.gitDirIdentity) {
    return { status: 'recorded', path: run.creation.path, branch: run.creation.branch };
  }
  const intended = run.intended;
  if (!intended) {
    return run.creation || run.worktree
      ? { status: 'retained', path: run.creation?.path ?? run.worktree, reason: 'Missing host worktree ownership evidence' }
      : null;
  }
  const { checkout, baseSha, branch, path } = intended;
  const evidence = { checkout, baseSha, branch, path };
  try {
    if (!isAbsolute(checkout) || !isAbsolute(path) || !/^deps\/[a-z\d][a-z\d._-]*$/iu.test(branch) || !/^[a-f\d]{40}$/u.test(baseSha)) {
      throw new Error('Invalid recorded checkout, worktree path, base SHA or branch');
    }
    const env = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_OPTIONAL_LOCKS: '0' };
    const git = async (...argv) => (await exec('git', ['--no-replace-objects', '-C', checkout, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...argv],
      { env, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 })).stdout;
    if (await realpath((await git('rev-parse', '--show-toplevel')).trimEnd()) !== await realpath(checkout) ||
        (await git('rev-parse', '--verify', baseSha + '^{commit}')).trimEnd() !== baseSha) {
      throw new Error('Could not establish the recorded primary checkout and base');
    }
    try { await lstat(path); evidence.pathExists = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; evidence.pathExists = false; }
    const ref = 'refs/heads/' + branch;
    const refs = (await git('for-each-ref', '--format=%(refname)%00%(objectname)', '--', ref)).trimEnd().split('\n');
    evidence.branchSha = refs.map(line => line.split('\0')).find(([name]) => name === ref)?.[1] ?? null;
    const registrations = (await git('worktree', 'list', '--porcelain', '-z')).split('\0');
    evidence.registered = registrations.includes('worktree ' + path) || registrations.includes('branch ' + ref);
    if (evidence.pathExists || evidence.branchSha || evidence.registered) {
      throw new Error('Host worktree, branch or registration exists without a creation receipt');
    }
    return { ...evidence, status: 'absent' };
  } catch (error) {
    return { ...evidence, status: 'retained', reason: error.message };
  }
}

function expectedReceipts(run) {
  const expected = new Set();
  for (const resource of run.resources ?? []) {
    const role = /^(\S+) worker cleanup failed\b/u.exec(resource)?.[1];
    if (role) expected.add(role);
  }
  for (const worker of run.recovery?.workers ?? []) if (worker.status === 'retained') expected.add(worker.role);
  return expected;
}

export async function reconcileRunWorkers(ledger, saved, { launch } = {}) {
  ledger.assertLocked();
  // Fresh state avoids acting on a previous read of a now-changed run.
  const run = await ledger.getRun(saved.runId);
  const active = activeStates.has(run.state);
  const owner = run.state === 'engine-running' ? 'engine PID ' + (run.enginePid ?? 'unknown') : 'owner PID ' + run.ownerPid;
  const activeReason = `Active run retained; ${owner} on ${run.hostname} is live or unverified`;
  const dir = ledger.runDir(run.runId);
  const receipts = new Set((await readdir(dir)).filter(name => name.startsWith('worker-') && name.endsWith('.json')).map(name => name.slice(7, -5)));
  const workers = [];
  const blockers = active ? [activeReason] : [];
  for (const role of [...new Set([...receipts, ...expectedReceipts(run)])].sort()) {
    if (active) {
      workers.push({ role, status: 'retained', reason: activeReason });
      continue;
    }
    try {
      if (!receipts.has(role)) throw new Error('Missing receipt for previously reported worker');
      const receipt = await closeRecordedWorker(dir, role, { launch, expectedRunId: run.runId, expectedRepository: run.repository });
      workers.push({ role, id: receipt.id ?? null, context: receipt.context, daemon: receipt.daemon, status: receipt.state });
    } catch (error) {
      workers.push({ role, status: 'retained', reason: error.message });
      blockers.push(role + ' worker retained: ' + error.message);
    }
  }
  const host = await inspectHost(run);
  if (host?.status === 'retained') blockers.push('Host worktree retained at ' + host.path + ': ' + host.reason);
  const recovery = { status: blockers.length ? 'retained' : 'ok', workers, host, blockers };
  if (JSON.stringify(run.recovery) !== JSON.stringify(recovery)) await ledger.updateRun(run.runId, { recovery });
  if (blockers.length) throw new Error(run.runId + ': ' + blockers.join('; '));
  return recovery;
}

export async function reconcileInterrupted(ledger, options) {
  ledger.assertLocked();
  const failures = [];
  const results = [];
  try { await ledger.recover(); }
  catch (error) { failures.push(error.message); }
  for (const run of await ledger.listRuns()) {
    // An engine whose process identity is unknown retains its worker. Other
    // terminal runs can still release the resources they demonstrably own.
    if (!activeStates.has(run.state) && run.recovery?.status === 'ok') continue;
    try { results.push({ runId: run.runId, recovery: await reconcileRunWorkers(ledger, run, options) }); }
    catch (error) { failures.push(error.message); }
  }
  if (failures.length) throw new Error(failures.join('\n'));
  return results;
}
