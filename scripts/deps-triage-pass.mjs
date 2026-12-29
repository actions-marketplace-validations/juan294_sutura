import {pilotInWindow} from './deps-triage-pilot.mjs';
import {randomUUID} from 'node:crypto';
import {lstat,mkdir,readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {repositoryInventory} from './deps-triage-inventory.mjs';
import {reconcileInterrupted} from './deps-triage-recovery.mjs';
import {runRepository} from './deps-triage-run.mjs';
import {writePrivateAtomic} from './fleet-incident-queue.mjs';

export async function pilotBudgetRemaining(pilot,ledger,date) {
  if (!pilot) return Infinity;
  const start = Date.parse(pilot.startAt);
  const end = Date.parse(pilot.endAt);
  const limit = pilot.thresholds?.totalUsd;
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(limit) || limit < 0 || !pilot.pilotId) {
    throw Error('Pilot record has an invalid window or cost limit');
  }
  if (date.getTime() < start || date.getTime() >= end) return 0;
  let used = 0;
  for (const run of await ledger.listRuns()) {
    if (run.pilotId !== pilot.pilotId || !run.reservation) continue;
    const cost = run.costUsd ?? run.reservation.capUsd;
    if (!Number.isFinite(cost) || cost < 0) throw Error('Invalid cost in pilot run ' + run.runId);
    used += cost;
  }
  return Math.max(0,limit-used);
}

const attention = state => !['no-change','candidate-ready','declined'].includes(state);

function runDetails(runs) {
  return {
    runIds:runs.map(run => run.runId),
    candidates:runs.filter(run => run.state === 'candidate-ready').map(run => run.runId),
    retained:runs.filter(run => run.cleanup && run.cleanup.status !== 'removed')
      .map(run => ({runId:run.runId,...run.cleanup})),
    needsOwner:[...new Set(runs.flatMap(run => run.needsOwner ?? []))],
  };
}

async function recoverPasses(directory,ledger,now) {
  let runs;
  for (const name of await readdir(directory)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const path = join(directory,name);
    const info = await lstat(path);
    if (!info.isFile() || (info.mode & 0o077)) throw Error('Invalid pass receipt ' + name);
    const prior = JSON.parse(await readFile(path,'utf8'));
    if (name !== prior.passId + '.json' || !Array.isArray(prior.repositories)) throw Error('Invalid pass identity ' + name);
    if (prior.state !== 'running') continue;
    runs ??= await ledger.listRuns();
    const recorded = runs.filter(run => run.passId === prior.passId);
    const rows = new Map(prior.repositories.map(row => [row.repository,row]));
    const slugs = new Set([...(prior.scope ?? []),...rows.keys(),...recorded.map(run => run.repository)]);
    prior.repositories = [...slugs].map(repository => {
      const row = rows.get(repository);
      const owned = recorded.filter(run => run.repository === repository);
      return {...row,repository,...runDetails(owned),status:row?.status ?? (row || owned.length ? 'interrupted' : 'unvisited')};
    });
    prior.state = 'interrupted';
    prior.recoveredAt = now().toISOString();
    await writePrivateAtomic(path,prior);
  }
}

export async function runAll({stateDir,ledger,config,gh,now = () => new Date(),pilot,pilotOnly = Boolean(pilot),dependencies = {}}) {
  ledger.assertLocked();
  const repositories = pilotOnly ? pilot.repositories.map(slug =>
    config.repositories.find(repo => repo.slug === slug) ?? {slug,status:'blocked(checkout)',reason:'Missing from current configuration'}) : config.repositories;
  const pass = {passId:randomUUID(),pilotOnly,pilotId:pilot?.pilotId ?? null,startedAt:now().toISOString(),state:'running',scope:repositories.map(repo=>repo.slug),repositories:[]};
  const directory = join(stateDir,'passes');
  await mkdir(directory,{recursive:true,mode:0o700});
  const info = await lstat(directory);
  if (!info.isDirectory() || (info.mode & 0o077)) throw Error('Passes require a private directory');
  const save = () => writePrivateAtomic(join(directory,pass.passId+'.json'),pass);
  await recoverPasses(directory,ledger,now);
  await save();
  let stopped;
  try {
    await ledger.assertRunnable();
    await (dependencies.reconcile ?? reconcileInterrupted)(ledger);
    const track = dependencies.track ?? (await import('./deps-triage-track.mjs')).trackCandidates;
    pass.tracking = await track({config,ledger,now});
  } catch (error) {
    stopped = (await ledger.status()).halt ? 'halted' : 'blocked(recovery)';
    pass.reason = error.message;
  }
  for (const repo of repositories) {
    const row = {repository:repo.slug,runIds:[],tracking:(pass.tracking ?? []).filter(item => item.repository === repo.slug)};
    pass.repositories.push(row);
    const enrolled = pilot?.repositories.includes(repo.slug) ? pilot : null;
    const remainingBudget = () => pilotBudgetRemaining(enrolled,ledger,now());
    try {
      if (stopped) row.status = stopped;
      else if (enrolled && !pilotInWindow(enrolled,now())) {
        row.status = 'blocked(budget)';
        row.reason = 'Outside the recorded pilot window';
      }
      else {
        const getInventory = dependencies.inventory ?? repositoryInventory;
        row.inventory = await getInventory(repo,gh,now(),config.minAgeDays);
        await save();
        const processRepository = dependencies.run ?? runRepository;
        const result = await processRepository({repo,config:enrolled ? {...config,budgets:enrolled.budgets} : config,ledger,inventory:row.inventory,passId:pass.passId,pilotId:enrolled?.pilotId ?? null,remainingBudget});
        Object.assign(row,runDetails(result.runs));
        row.queued = result.queued.map(update => update.key);
        row.skipped = result.skipped;
        const issue = result.runs.find(run => attention(run.state));
        row.status = issue?.state ?? (row.candidates.length ? 'candidate-ready' : result.runs[0]?.state ?? 'no-change');
        if (issue?.reason) row.reason = issue.reason;
        if (row.skipped.some(update => update.reason === 'budget') && !attention(row.status)) row.status = 'blocked(budget)';
        if (result.runs.some(run => run.state === 'failed(safety)')) stopped = 'halted';
      }
    } catch (error) {
      const recorded = (await ledger.listRuns()).filter(run => run.passId === pass.passId && run.repository === repo.slug);
      Object.assign(row,runDetails(recorded));
      row.reason = error.message;
      if ((await ledger.status()).halt) stopped = 'halted';
      row.status = stopped ?? 'failed(incomplete)';
    }
    await save();
  }
  const needsTrackingReview = result => ['stale','blocked(tracking)'].includes(result.state) ||
    ['retained','cleanup-failed'].includes(result.cleanup?.status);
  const issues = new Set(pass.repositories.filter(row => attention(row.status) || row.needsOwner?.length || row.retained?.length).map(row => row.repository));
  for (const result of pass.tracking ?? []) if (needsTrackingReview(result)) issues.add(result.repository);
  pass.state = stopped ?? (issues.size ? 'attention' : 'complete');
  pass.finishedAt = now().toISOString();
  await save();
  try {
    const notify = dependencies.notify ?? (await import('./deps-triage-schedule.mjs')).notifyPass;
    const ready = pass.repositories.reduce((total,row) => total + (row.candidates?.length ?? 0),0);
    pass.notification = await notify({title:'Dependency triage ' + pass.state,message:ready + ' candidates ready. Repositories needing attention: ' + issues.size + '.'});
  } catch (error) { pass.notification = {ok:false,reason:error.message}; }
  await save();
  return pass;
}
