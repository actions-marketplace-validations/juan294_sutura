import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';
import { acquireProcessLock } from './live-process-lock.mjs';

const activeStates = new Set(['planned', 'worktree-created', 'engine-running', 'verifying']);
const idPattern = /^\d{8}T\d{6}Z-[\da-f-]{36}$/u;
const isRepository = slug => typeof slug === 'string' && slug.includes('/');
const isUpdateKey = key => typeof key === 'string' && key.includes(':');
const updateKey = item => typeof item === 'string' ? item : item?.key;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

async function info(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function directory(path, create = false) {
  if (create) await mkdir(path, { mode: 0o700, recursive: true });
  const stat = await info(path);
  if (!stat) return false;
  if (!stat.isDirectory() || (stat.mode & 0o077)) throw new Error(`${path}: expected a private directory`);
  return true;
}

async function json(path, fallback) {
  const stat = await info(path);
  if (!stat && arguments.length === 2) return fallback;
  if (!stat?.isFile() || (stat.mode & 0o077)) throw new Error(`${path}: expected a private regular file`);
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { throw new Error(`${path}: ${error.message}`, { cause: error }); }
}

function nonnegative(value, name) {
  if (!Number.isFinite(value) || value < 0) throw new Error(`Invalid ${name}: expected a nonnegative finite amount`);
  return value;
}

function health(pid, host) {
  if (host !== hostname() || !Number.isSafeInteger(pid) || pid <= 0) return 'unknown';
  try { process.kill(pid, 0); return 'alive'; }
  catch (error) { return error.code === 'ESRCH' ? 'dead' : 'unknown'; }
}

export function countsAsUpdateFailure(run) {
  return run.state === 'held(policy)' || (run.state.startsWith('failed(') && run.attemptChargeable !== false);
}

// Run records are authoritative. A terminal record can be on disk before
// updates.json if the process dies between the two atomic writes.
function applyAttempts(index, run) {
  if (activeStates.has(run.state) || index.processed.includes(run.runId)) return false;
  const repo = index.repositories[run.repository] ??= {};
  const outcomes = new Map((run.outcomes ?? []).map(item => [item.key, item]));
  const failed = countsAsUpdateFailure(run);
  const reserved = run.class !== 'base-control' && run.reservation != null;
  const infrastructureFailure = reserved && (run.state === 'interrupted' ||
    run.attemptChargeable === false && (run.state.startsWith('failed(') || run.state === 'blocked(engine-auth)'));
  for (const update of run.updates) {
    const key = typeof update === 'string' ? update : update.key;
    const outcome = outcomes.get(key);
    const dropped = ['candidate-ready', 'no-change', 'dropped'].includes(run.state) && outcome?.outcome === 'dropped';
    const declined = run.state === 'declined' && outcome?.outcome === 'declined';
    if (reserved && !infrastructureFailure && !repo[key]?.infrastructureHold && repo[key]?.infrastructureReasons) {
      delete repo[key].infrastructureReasons;
    }
    if (!failed && !dropped && !declined && !infrastructureFailure) continue;
    const entry = repo[key] ??= { failedAttempts: 0, reasons: [], needsOwner: false, declined: false };
    if (infrastructureFailure) {
      if (!entry.infrastructureHold) {
        entry.infrastructureReasons = [...(entry.infrastructureReasons ?? []),run.reason ?? run.state];
        if (entry.infrastructureReasons.length >= 2) entry.infrastructureHold = true;
      }
    } else if (declined) {
      entry.declined = true;
      entry.citedPath = outcome.citedPath;
    } else {
      entry.failedAttempts++;
      entry.reasons = [...entry.reasons, dropped ? outcome.reason : (run.reason ?? run.state)].slice(-2);
      entry.needsOwner = entry.failedAttempts >= 2;
    }
  }
  index.processed.push(run.runId);
  return true;
}

export function createLedger(stateDir, { now = () => new Date() } = {}) {
  const lockPath = join(stateDir, 'run.lock');
  const haltPath = join(stateDir, 'HALT.json');
  const runsDir = join(stateDir, 'runs');
  const updatesPath = join(stateDir, 'updates.json');
  const timestamp = () => now().toISOString();
  let ownsLock = false;

  function requireLock() {
    if (!ownsLock) throw new Error(`Ledger write requires ownership of ${lockPath}`);
  }
  function runDir(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw new Error(`Invalid run ID: ${id}`);
    return join(runsDir, id);
  }
  async function lock() {
    await directory(stateDir, true);
    let release;
    try { release = await acquireProcessLock(lockPath); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const owner = await json(lockPath, null).catch(() => null);
      throw new Error(`${error.message}; holder PID: ${owner?.pid ?? 'unknown'}`, { cause: error });
    }
    ownsLock = true;
    return async () => { await release(); ownsLock = false; };
  }
  async function getRun(id) {
    const path = runDir(id);
    await directory(stateDir);
    await directory(runsDir);
    if (!await directory(path)) throw new Error(`${path}: unknown run ID`);
    const value = await json(join(path, 'run.json'));
    if (value?.runId !== id || !Array.isArray(value.updates) || typeof value.state !== 'string') {
      throw new Error(`${path}: invalid run record`);
    }
    return value;
  }
  async function scanRuns() {
    const runs = [];
    const unfinishedInitializations = [];
    if (await directory(stateDir) && await directory(runsDir)) {
      for (const entry of (await readdir(runsDir)).sort()) {
        if (entry.startsWith('.') && entry.endsWith('.creating') && idPattern.test(entry.slice(1, -9))) {
          unfinishedInitializations.push(join(runsDir, entry));
          continue;
        }
        if (idPattern.test(entry)) runs.push(await getRun(entry));
      }
    }
    return { runs, unfinishedInitializations };
  }
  async function listRuns() { return (await scanRuns()).runs; }
  async function readIndex() {
    await directory(stateDir);
    const index = await json(updatesPath, { processed: [], repositories: {} });
    if (!Array.isArray(index?.processed) || !isRecord(index.repositories)) {
      throw new Error(`${updatesPath}: invalid update index`);
    }
    return index;
  }
  async function assertRunnable() {
    await directory(stateDir);
    const halt = await json(haltPath, undefined);
    if (halt === undefined) return;
    if (!halt?.runId || !halt.reason) throw new Error(`${haltPath}: invalid HALT record; inspect before running deps:triage resume`);
    throw new Error(`Halted after ${halt.runId}: ${halt.reason}. Review the report and run deps:triage resume.`);
  }
  async function createRun(fields) {
    requireLock();
    await assertRunnable();
    if (!isRepository(fields.repository) || !Array.isArray(fields.updates)) {
      throw new Error('A run needs a repository slug and a list of updates');
    }
    const keys = fields.updates.map(updateKey);
    if (keys.some(key => !isUpdateKey(key)) || new Set(keys).size !== keys.length) {
      throw new Error('Run updates must have unique ecosystem keys');
    }
    const createdAt = timestamp();
    const runId = createdAt.replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z') + '-' + randomUUID();
    await directory(runsDir, true);
    const staging = join(runsDir, '.' + runId + '.creating');
    await mkdir(staging, { mode: 0o700 });
    const run = { ...fields, runId, state: 'planned', createdAt, hostname: hostname(), ownerPid: process.pid };
    try {
      await writePrivateAtomic(join(staging, 'run.json'), run);
      await rename(staging, runDir(runId));
      const parent = await open(runsDir, 'r');
      try { await parent.sync(); } finally { await parent.close(); }
    } finally { await rm(staging, { force: true, recursive: true }); }
    return run;
  }
  async function updateRun(id, patch) {
    requireLock();
    const run = await getRun(id);
    for (const immutable of ['runId', 'createdAt', 'completedAt', 'passId', 'pilotId', 'repository', 'updates', 'hostname', 'ownerPid']) {
      if (Object.hasOwn(patch, immutable)) throw new Error(`Run field ${immutable} is immutable`);
    }
    if (patch.costUsd != null) nonnegative(patch.costUsd, 'costUsd');
    if (!activeStates.has(run.state) && patch.state && patch.state !== run.state) {
      throw new Error(`Run ${id} is terminal (${run.state})`);
    }
    const next = { ...run, ...patch, updatedAt: timestamp() };
    if (activeStates.has(run.state) && !activeStates.has(next.state)) next.completedAt = next.updatedAt;
    await writePrivateAtomic(join(runDir(id), 'run.json'), next);
    if (!activeStates.has(next.state)) {
      const index = await readIndex();
      if (applyAttempts(index, next)) await writePrivateAtomic(updatesPath, index);
    }
    return next;
  }
  async function dailySpend(day = timestamp().slice(0, 10)) {
    let total = 0;
    for (const run of await listRuns()) {
      if (run.reservation?.day !== day) continue;
      total += nonnegative(run.costUsd ?? run.reservation.capUsd, 'reserved or measured cost');
    }
    return total;
  }
  async function reserve(id, capUsd, dailyUsd) {
    requireLock();
    await assertRunnable();
    const run = await getRun(id);
    if (run.reservation || !activeStates.has(run.state)) throw new Error(`Cannot reserve engine budget for ${id} in state ${run.state}`);
    nonnegative(dailyUsd, 'daily budget');
    nonnegative(capUsd, 'engine cap');
    const day = timestamp().slice(0, 10);
    if (capUsd === 0 || (await dailySpend(day)) + capUsd > dailyUsd) throw new Error('Insufficient daily engine budget');
    return updateRun(id, { reservation: { day, capUsd }, costUsd: null });
  }
  async function readUpdatesByRepository(slugs) {
    // Each read parses a private copy. Apply holds in receipt order, including
    // candidates from before tracking, without writing them back to the index.
    const { repositories } = await readIndex();
    const byRepo = new Map();
    for (const slug of slugs) {
      const updates = repositories[slug];
      if (updates !== undefined && (!isRecord(updates) || !Object.values(updates).every(isRecord))) {
        throw new Error(`${updatesPath}: invalid update entries for ${slug}`);
      }
      byRepo.set(slug, updates ?? {});
    }
    for (const run of await listRuns()) {
      if (run.state !== 'candidate-ready' || run.cleanup?.status === 'removed' ||
          ['integrated-unchanged','integrated-modified','superseded'].includes(run.tracking?.state)) continue;
      // A damaged receipt must not make its updates appear ready for another run.
      const invalid = () => new Error(`${join(runDir(run.runId), 'run.json')}: invalid candidate receipt`);
      const outcomes = run.outcomes ?? [];
      if (!isRepository(run.repository) ||
          !Array.isArray(outcomes) || outcomes.length !== run.updates.length) throw invalid();
      const keys = new Set(run.updates.map(updateKey));
      const updates = byRepo.get(run.repository);
      for (const outcome of outcomes) {
        if (!isUpdateKey(outcome?.key) || !keys.delete(outcome.key) ||
            !['applied', 'applied-with-fix', 'dropped'].includes(outcome.outcome)) throw invalid();
        if (updates && outcome.outcome !== 'dropped') {
          (updates[outcome.key] ??= {}).pendingCandidate = run.runId;
        }
      }
    }
    return byRepo;
  }
  async function readUpdates(repo) {
    return (await readUpdatesByRepository([repo])).get(repo);
  }
  async function retry(repo, key) {
    requireLock();
    const index = await readIndex();
    if (!Object.hasOwn(index.repositories[repo] ?? {}, key)) return false;
    const entry = index.repositories[repo][key];
    if (entry.infrastructureHold && !entry.needsOwner && !entry.declined && entry.failedAttempts > 0) {
      delete entry.infrastructureHold;
      delete entry.infrastructureReasons;
    } else {
      delete index.repositories[repo][key];
    }
    await writePrivateAtomic(updatesPath, index);
    return true;
  }
  async function recover() {
    requireLock();
    const runs = await listRuns();
    const blockers = [];
    for (const run of runs) {
      if (!activeStates.has(run.state)) continue;
      if (run.state === 'engine-running') {
        const state = health(run.enginePid, run.hostname);
        if (state !== 'dead') {
          blockers.push(`Run ${run.runId} engine PID ${run.enginePid ?? 'unknown'} is ${state}; worktree retained`);
          continue;
        }
      } else if (run.hostname !== hostname() || (run.ownerPid !== process.pid && health(run.ownerPid, run.hostname) !== 'dead')) {
        blockers.push(`Run ${run.runId} owner PID ${run.ownerPid} could still be active; worktree retained`);
        continue;
      }
      await updateRun(run.runId, { state: 'interrupted' });
    }
    const index = await readIndex();
    let changed = false;
    for (const run of runs) if (applyAttempts(index, run)) changed = true;
    if (changed) await writePrivateAtomic(updatesPath, index);
    if (blockers.length) throw new Error(blockers.join('\n'));
  }
  async function status() {
    const { runs, unfinishedInitializations } = await scanRuns();
    for (const run of runs) {
      if (run.state === 'engine-running' && health(run.enginePid, run.hostname) === 'dead') run.state = 'interrupted';
    }
    const owner = await json(lockPath, null);
    const lock = owner ? { pid: owner.pid, hostname: owner.hostname } : null;
    return { lock, halt: await json(haltPath, null), runs, unfinishedInitializations };
  }
  async function halt(id, reason) {
    requireLock();
    await getRun(id);
    const previous = await json(haltPath, null);
    if (previous) return previous;
    const receipt = { runId: id, reason, haltedAt: timestamp() };
    await writePrivateAtomic(haltPath, receipt);
    return receipt;
  }
  async function resume(reason) {
    requireLock();
    if (typeof reason !== 'string' || !reason.trim()) throw new Error('Resume requires a reason');
    const halt = await json(haltPath, null);
    if (!halt) throw new Error('No recorded safety halt to resume');
    await getRun(halt.runId);
    const receipt = { halt, reason, resumedAt: timestamp(), resumedBy: userInfo().username };
    await writePrivateAtomic(join(runDir(halt.runId), 'resume.json'), receipt);
    await rm(haltPath);
    return receipt;
  }
  return { runDir, lock, assertLocked: requireLock, assertRunnable, createRun, getRun, listRuns, updateRun, reserve, dailySpend, readUpdates, readUpdatesByRepository, retry, recover, status, halt, resume };
}
