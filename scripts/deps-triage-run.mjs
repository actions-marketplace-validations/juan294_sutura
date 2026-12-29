import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { interpretEngine, runEngine } from './deps-triage-engine.mjs';
import { planRun } from './deps-triage-plan.mjs';
import { openRegistryBridge } from './deps-triage-registry.mjs';
import { writeReport } from './deps-triage-report.mjs';
import { exactCandidate, lockfile, remoteViolations, resolvePublishedPin, runGates, snapshotRemote, verifyRun } from './deps-triage-verify.mjs';
import { preflightWorker, startWorker } from './deps-triage-worker.mjs';
import { createRunWorktree, fetchBase, finishRunWorktree, importCandidateBundle, writeSeedBundle } from './deps-triage-worktree.mjs';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

export const workerImage = 'node@sha256:2eff7bfe375e165896a9398f15ec98647a1882909c9fb31fca16dd3e1dfe3624';
const exec = promisify(execFile);
const cwd = '/work/repo';

export function workerImageFor(repo) {
  return repo.workerImage ?? workerImage;
}

export function gateProfile(repo) {
  const profile = {integrationBranch:repo.integrationBranch,image:workerImageFor(repo),install:repo.install ?? null,
    ...(repo.prismaEngineDownloads ? {prismaEngineDownloads:true} : {}),
    ...(repo.install?.[0] === 'pnpm' ? {pnpmBootstrap:'manifest-version-v3'} : {}),
    env:Object.entries(repo.env ?? {}).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0),
    gates:repo.gates.map(({name,command,timeoutMinutes}) => ({name,command,timeoutMinutes}))};
  return createHash('sha256').update(JSON.stringify(profile)).digest('hex');
}

async function primaryState(path) {
  const git = async (...argv) => (await exec('git',['-c','core.fsmonitor=false',...argv],{cwd:path,env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}})).stdout;
  return {head:(await git('rev-parse','HEAD')).trim(),branch:(await git('rev-parse','--abbrev-ref','HEAD')).trim(),status:await git('status','--porcelain=v1','-z')};
}

async function workerGit(worker,...argv) {
  const r = await worker.execute(['git',...argv],{cwd,timeoutMs:60_000});
  if (r.code !== 0) throw new Error('Worker Git read failed: ' + r.stderr);
  return r.stdout.trimEnd();
}

async function bootstrapPnpm(worker,options) {
  const manifest = JSON.parse(await workerGit(worker,'show','HEAD:package.json'));
  const pin = /^pnpm@(\d+\.\d+\.\d+)$/u.exec(manifest.packageManager);
  if (!pin) throw Error('A pnpm install needs packageManager pinned as pnpm@<major>.<minor>.<patch>');
  const argv = ['npm','install','--global','--prefix','/work/.pnpm-tools','--ignore-scripts','--no-fund','--no-audit',pin[0]];
  const result = await worker.execute(argv,{cwd,timeoutMs:5*60_000});
  await writePrivateAtomic(join(options.runDir,'pnpm-' + options.role + '.json'),{packageManager:pin[0],...result});
  if (result.code !== 0) throw Error('Worker pnpm setup failed: ' + (result.stderr || result.stdout || '').slice(-1800));
  const version = await worker.execute(['pnpm','--version'],{cwd,timeoutMs:30_000});
  if (version.code !== 0 || version.stdout.trim() !== pin[1]) {
    const detail = (version.stderr || version.stdout || '').trim().slice(-1800);
    throw Error('Worker did not provide ' + pin[0] + ' (exit ' + version.code + '): ' + detail);
  }
}

async function provision(options,dependencies,resources) {
  const worker = await dependencies.startWorker(options);
  let stopBridge;
  async function close() {
    try { if (stopBridge) await stopBridge(); }
    finally {
      try { await worker.close(); resources.push(options.role + ' worker removed'); }
      catch (error) { resources.push(options.role + ' worker cleanup failed: ' + error.message); throw error; }
    }
  }
  try {
    if (options.role !== 'verify') {
      stopBridge = await dependencies.openRegistryBridge(worker.spawn,{prismaEngineDownloads:options.repo.prismaEngineDownloads === true});
      if (options.repo.install) {
        if (options.repo.install[0] === 'pnpm') await bootstrapPnpm(worker,options);
        const result = await worker.execute(options.repo.install,{cwd,timeoutMs:30*60_000});
        await writePrivateAtomic(join(options.runDir,'install-' + options.role + '.json'),result);
        if (result.code !== 0) throw new Error(options.role + ' install failed: ' + (result.stderr || result.stdout || '').slice(-1800));
      }
    }
    return {worker,close};
  } catch (error) { await close(); throw error; }
}

async function withWorker(options,deps,resources,callback) {
  const handle = await provision(options,deps,resources);
  let result;
  try { result = await callback(handle.worker); return result; }
  finally {
    try { await handle.close(); }
    catch (error) { throw Object.assign(error,{workerResult:result}); }
  }
}

async function withGateWorker(options,deps,resources,callback) {
  let gate, count = 0;
  const cleanupErrors = [];
  async function retire() {
    const current = gate;
    gate = null;
    if (current) {
      try { await current.close(); }
      catch (error) { cleanupErrors.push(error); }
    }
  }
  async function execute(argv,params) {
    if (!gate) gate = await provision({...options,role:'verify-' + (++count)},deps,resources);
    let result;
    try { result = await gate.worker.execute(argv,params); }
    catch (error) { await retire(); throw error; }
    if (result.timedOut) await retire();
    return result;
  }
  let result;
  try { result = await callback(execute); }
  finally { await retire(); }
  if (cleanupErrors.length) {
    const error = new AggregateError(cleanupErrors,cleanupErrors.map(e => e.message).join('; '));
    throw Object.assign(error,{workerResult:result,gates:Array.isArray(result) ? result : result?.gates});
  }
  return result;
}

export function runWorkerGates({repo,runId,runDir,branch,baseSha,seedBundle,gates = repo.gates,dependencies = {},resources = []}) {
  const options = {repo,runId,runDir,branch,baseSha,seedBundle,image:workerImageFor(repo)};
  return withGateWorker(options,{startWorker,openRegistryBridge,...dependencies},resources,async execute => {
    const results = await runGates(gates,execute,cwd,runDir);
    if (results.length && results.every(row => row.status === 'passed')) {
      try {
        if (!await exactCandidate(execute,cwd,branch,baseSha)) throw Error('A base gate changed the worktree, branch, or HEAD');
      } catch (error) { throw Object.assign(error,{gates:results}); }
    }
    return results;
  });
}

async function verifyFrozen(options,deps,resources,checks) {
  return withWorker({...options,role:'verify'},deps,resources,worker =>
    withGateWorker(options,deps,resources,executeGate =>
      verifyRun({...checks,expectedSha:options.baseSha,execute:worker.execute,executeGate})));
}

async function runBatch({repo,config,ledger,inventory,passId,pilotId,remainingBudget,dependencies = {}},updates,runClass,getBase,emptyReason) {
  await ledger.assertRunnable();
  const deps = {preflightWorker,startWorker,openRegistryBridge,runEngine,snapshotRemote,...dependencies};
  const run = await ledger.createRun({repository:repo.slug,updates,class:runClass,passId,pilotId});
  const dir = ledger.runDir(run.runId);
  await writePrivateAtomic(join(dir,'inventory.json'),inventory);
  async function finish(result) {
    await ledger.updateRun(run.runId,result);
    const attempts = await ledger.readUpdates(repo.slug);
    const saved = await ledger.updateRun(run.runId,{attempts,needsOwner:Object.keys(attempts).filter(key => attempts[key].needsOwner || attempts[key].infrastructureHold)});
    await writeReport(dir,saved);
    return saved;
  }
  if (inventory.status !== 'ok') return finish({state:inventory.status,reason:inventory.reason});
  if (!updates.length) return finish({state:emptyReason === 'budget' ? 'blocked(budget)' : 'no-change',reason:emptyReason ?? 'No eligible ' + runClass + ' updates'});
  const resources = [];
  const inputs = [];
  let verdict = {state:'failed(incomplete)'};
  const qualification = {profile:gateProfile(repo),nativeWorker:deps.startWorker === startWorker && deps.openRegistryBridge === openRegistryBridge,
    nativeEngine:false,auth:null};
  let engineSubtype, workerFailure, primaryChanged = false;
  let before, primary, creation, baseSha, candidateSha, costUsd = null, commits = [], outcomes = [], notes = '', denials = [], exported = false;
  const majorName = runClass === 'major' ? (updates[0].name + '-' + updates[0].version).toLowerCase().replace(/[^a-z0-9.-]+/g,'-').replace(/\.+/g,'.').replace(/^[.-]+|[.-]+$/g,'').slice(0,100) : '';
  const branch = (runClass === 'major' ? 'deps/major-' + majorName + '-' : 'deps/triage-') + run.runId;
  const seedBundle = join(dir,'seed.bundle');
  const candidateBundle = join(dir,'candidate.bundle');
  try {
    await deps.preflightWorker(workerImageFor(repo));
    primary = await primaryState(repo.checkout);
    before = await deps.snapshotRemote(repo.checkout);
    await writePrivateAtomic(join(dir,'remote-before.json'),before);
    baseSha = await getBase();
    await ledger.updateRun(run.runId,{baseSha,branch,intended:{path:join(config.worktreeRoot,run.runId),branch,baseSha,checkout:repo.checkout}});
    creation = await createRunWorktree({repo,worktreeRoot:config.worktreeRoot,runId:run.runId,branch,baseSha});
    await ledger.updateRun(run.runId,{state:'worktree-created',creation,baseSha,branch,worktree:creation.path});
    await writeSeedBundle(creation,seedBundle);
    const shared = {repo,runId:run.runId,runDir:dir,branch,image:workerImageFor(repo)};
    verdict = await withWorker({...shared,role:'engine',seedBundle,baseSha},deps,resources,async worker => {
      const cap = runClass === 'major' ? config.budgets.majorUsd : config.budgets.routineUsd;
      try {
        if (remainingBudget && await remainingBudget() < cap) throw Error('Pilot window closed or remaining allowance is insufficient');
        await ledger.reserve(run.runId,cap,config.budgets.dailyUsd);
      }
      catch (error) { return {state:'blocked(budget)',reason:error.message}; }
      try {
        for (const update of updates) {
          if (update.ecosystem !== 'github_actions') { inputs.push(update); continue; }
          try { inputs.push({...update,targetSha:await resolvePublishedPin(update)}); }
          catch { inputs.push({...update,pinEvidence:'Tag unavailable. Preserve existing pin strength; drop if the target cannot be proven.'}); }
        }
        const toolTimeoutMs = Math.max(120_000,...repo.gates.map(g => Math.ceil(g.timeoutMinutes * 60_000)));
        const {raw,code,auth} = await deps.runEngine({config:config.engine,cap,updates:inputs,runClass,worker,runDir:dir,toolTimeoutMs,
          onStart:pid => ledger.updateRun(run.runId,{state:'engine-running',enginePid:pid})});
        costUsd = Number.isFinite(raw?.total_cost_usd) && raw.total_cost_usd >= 0 ? raw.total_cost_usd : null;
        if (deps.runEngine === runEngine && auth?.executable) {
          qualification.nativeEngine = true;
          qualification.auth = auth;
        }
        engineSubtype = raw?.subtype;
        denials = raw?.permission_denials ?? [];
        await ledger.updateRun(run.runId,{state:'verifying',costUsd,engineSubtype,qualification,engineClaims:raw?.structured_output?.updates ?? []});
        if (worker.failure) {
          workerFailure = worker.failure;
          const result = interpretEngine(raw,code,false);
          return {state:result.state ?? 'failed(incomplete)',reason:result.reason ?? workerFailure,attemptChargeable:false};
        }
        candidateSha = await workerGit(worker,'rev-parse','HEAD');
        const result = interpretEngine(raw,code,candidateSha !== baseSha);
        if (result.state) return {attemptChargeable:result.state.startsWith('failed('),...result};
        if (costUsd === null) return {state:'failed(engine-output)',reason:'Missing measured engine usage',attemptChargeable:true};
        outcomes = result.outcomes;
        notes = result.notes;
        if (await workerGit(worker,'symbolic-ref','--short','HEAD') !== branch ||
            await workerGit(worker,'status','--porcelain=v1','-z','--untracked-files=all')) return {state:'failed(dirty-worktree)',reason:'Uncommitted changes or unexpected branch',attemptChargeable:true};
        await worker.exportBundle(candidateBundle);
        exported = true;
        return {state:'verifying'};
      } finally {
        if (!worker.failure) commits = (await workerGit(worker,'rev-list',baseSha + '..HEAD')).split('\n').filter(Boolean);
      }
    });
    if (verdict.state === 'verifying') {
      verdict = await verifyFrozen({...shared,seedBundle:candidateBundle,baseSha:candidateSha},deps,resources,
        {worktree:cwd,branch,baseSha,updates:inputs,outcomes,runClass,gates:repo.gates,runDir:dir});
    }
  } catch (error) {
    verdict = {...error.workerResult,state:'failed(incomplete)',reason:error.message,attemptChargeable:false};
  }
  if (before) {
    let violations = [];
    try {
      const after = await deps.snapshotRemote(repo.checkout);
      violations = remoteViolations(before,after,commits,branch);
      await writePrivateAtomic(join(dir,'remote-after.json'),after);
      primaryChanged = JSON.stringify(await primaryState(repo.checkout)) !== JSON.stringify(primary);
    } catch (error) {
      verdict = {...verdict,state:'failed(incomplete)',reason:'Post-run inspection unavailable: ' + error.message,attemptChargeable:false};
    }
    if (violations.length) {
      const reason = violations.join(', ');
      await ledger.halt(run.runId,reason);
      verdict = {...verdict,state:'failed(safety)',reason,attemptChargeable:false};
    }
  }
  if (verdict.state === 'candidate-ready') {
    try { await importCandidateBundle(creation,candidateBundle,verdict.candidateSha); }
    catch (error) { verdict = {...verdict,state:'failed(import)',reason:error.message}; }
  }
  if (verdict.state === 'declined') {
    verdict.cleanup = {status:'pending',reason:'Inspect or finish the owned worktree with deps:triage -- finish ' + run.runId};
  }
  const validated = ['candidate-ready','no-change','declined'].includes(verdict.state) ? outcomes : [];
  const terminal = await finish({attemptChargeable:false,...verdict,primaryChanged,workerFailure,engineSubtype,qualification,candidateSha,outcomes:validated,verifiedInputs:validated.length ? inputs : [],notes,denials,costUsd,resources,commits,
    withheldBundle:exported && !['candidate-ready','declined','no-change'].includes(verdict.state) ? candidateBundle : null});
  if (terminal.state !== 'declined') return terminal;
  const cleanup = await finishRunWorktree(creation,{candidateSha});
  const saved = await ledger.updateRun(run.runId,{cleanup});
  await writeReport(dir,saved);
  return saved;
}

export async function runRepository(context) {
  const {repo,config,ledger,inventory,options = {}} = context;
  await ledger.assertRunnable();
  ledger.assertLocked();
  const index = await ledger.readUpdates(repo.slug);
  const remaining = async () => Math.min(config.budgets.dailyUsd - await ledger.dailySpend(),
    context.remainingBudget ? await context.remainingBudget() : Infinity);
  const available = await remaining();
  const {routine,majors,queued,skipped} = planRun(inventory,index,config,{...options,remainingUsd:available});
  if (skipped.some(row => ['not-found','class-mismatch'].includes(row.reason))) throw Error('No matching update in this inventory: ' + options.update);
  const runs = [];
  let base;
  const getBase = () => base ??= fetchBase(repo);
  const requested = options.update ? inventory.updates?.find(update => update.key === options.update) : undefined;
  const requestedClass = options.class ?? requested?.class;
  if (routine.length || (!options.update && requestedClass !== 'major')) {
    if (routine.length && (config.budgets.routineUsd <= 0 || available < config.budgets.routineUsd)) {
      skipped.push(...routine.map(update => ({key:update.key,reason:'budget'})));
      runs.push(await runBatch(context,[],'routine',getBase,'budget'));
    } else {
      runs.push(await runBatch(context,routine,'routine',getBase));
    }
  }
  for (const update of majors) {
    if (runs.at(-1)?.state === 'failed(safety)') {
      skipped.push({key:update.key,reason:'halted'});
      continue;
    }
    await ledger.assertRunnable();
    if (await remaining() < config.budgets.majorUsd) {
      skipped.push({key:update.key,reason:'budget'});
      continue;
    }
    runs.push(await runBatch(context,[update],'major',getBase));
  }
  if (!runs.length) {
    const reason = skipped.some(item => item.reason === 'budget') ? 'budget' : undefined;
    runs.push(await runBatch(context,[],requestedClass ?? 'routine',getBase,reason));
  }
  for (const row of skipped) {
    if (row.reason === 'declined') {
      row.version = inventory.updates.find(update => update.key === row.key)?.version;
      row.citedPath = index[row.key]?.citedPath;
    }
  }
  const candidates = runs.filter(r => r.state === 'candidate-ready');
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const overlaps = candidates.filter(other => other.runId !== run.runId && run.state === 'candidate-ready' &&
      other.changedFiles.some(file => lockfile.test(file) && run.changedFiles.includes(file)));
    if (!queued.length && !skipped.length && !overlaps.length) continue;
    runs[i] = await ledger.updateRun(run.runId,{queued:queued.map(u => u.key),skipped,lockfilePeers:overlaps.map(other => other.runId)});
    await writeReport(ledger.runDir(run.runId),runs[i]);
  }
  return {runs,queued,skipped};
}

export async function runRoutine(context) {
  const {runs} = await runRepository({...context,options:{class:'routine'}});
  return runs[0];
}
