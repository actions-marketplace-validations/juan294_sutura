import {join} from 'node:path';
import {writeReport} from './deps-triage-report.mjs';
import {gateProfile,runWorkerGates,workerImageFor} from './deps-triage-run.mjs';
import {preflightWorker} from './deps-triage-worker.mjs';
import {createRunWorktree,fetchBase,finishRunWorktree,writeSeedBundle} from './deps-triage-worktree.mjs';

export async function runBaseControl({repo,ledger,worktreeRoot},{preflight = preflightWorker,runGates = runWorkerGates} = {}) {
  ledger.assertLocked();
  await ledger.assertRunnable();
  if (repo.status !== 'ready') throw Error(repo.reason ?? 'Repository checkout unavailable');
  const {runId} = await ledger.createRun({repository:repo.slug,class:'base-control',profile:gateProfile(repo),updates:[],costUsd:0});
  const runDir = ledger.runDir(runId);
  const branch = 'deps/control-' + runId;
  const seedBundle = join(runDir,'seed.bundle');
  const resources = [];
  let creation, cleanup, gates = [], state, reason;
  try {
    await preflight(workerImageFor(repo));
    const baseSha = await fetchBase(repo);
    const intended = {path:join(worktreeRoot,runId),branch,baseSha,checkout:repo.checkout};
    await ledger.updateRun(runId,{baseSha,branch,intended});
    creation = await createRunWorktree({repo,worktreeRoot,runId,branch,baseSha});
    await ledger.updateRun(runId,{creation,state:'worktree-created'});
    await writeSeedBundle(creation,seedBundle);
    await ledger.updateRun(runId,{state:'verifying'});
    gates = await runGates({repo,runId,runDir,branch,baseSha,seedBundle,gates:repo.gates,resources});
    state = gates.length === repo.gates.length && gates.length > 0 && gates.every(g => g.status === 'passed') ? 'base-passed' : 'failed(gates)';
    reason = 'Configured gates on unchanged integration commit ' + baseSha;
  } catch (error) {
    gates = error.gates ?? gates;
    state = 'failed(incomplete)';
    reason = error.message;
  } finally {
    if (creation) cleanup = await finishRunWorktree(creation,{expectedTip:creation.baseSha});
  }
  const saved = await ledger.updateRun(runId,{state,reason,gates,cleanup,resources,attemptChargeable:false});
  await writeReport(runDir,saved);
  return saved;
}
