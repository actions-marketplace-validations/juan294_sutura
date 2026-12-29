import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, open, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { countsAsUpdateFailure } from './deps-triage-ledger.mjs';
import { repositoryInventory } from './deps-triage-inventory.mjs';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

const day = 86400_000;
const hour = day / 24;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u;
const slug = /^[A-Za-z\d][A-Za-z\d-]*\/[A-Za-z\d_][A-Za-z\d_.-]*$/u;
const nonnegative = n => Number.isFinite(n) && n >= 0;
const states = new Set(['green','red','pending']);

function instant(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) throw Error('Invalid timestamp in pilot evidence');
  return ms;
}
const iso = ms => new Date(ms).toISOString();
const readClock = now => new Date(typeof now === 'function' ? now() : now).getTime();

async function privateDir(path) {
  let stat;
  try { stat = await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error(path + ' must be a private directory');
  return true;
}

async function privateJSON(path) {
  let file;
  try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error(path + ' must be a private regular file');
    const data = JSON.parse(await file.readFile('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error(path + ' must contain an object');
    return data;
  } finally { await file.close(); }
}

function validateEnrollment({repositories, thresholds, budgets}) {
  if (!Array.isArray(repositories) || repositories.length !== 3 || repositories.some(s => typeof s !== 'string' || !slug.test(s)) ||
      new Set(repositories.map(s => s.toLowerCase())).size !== 3) throw Error('Pilot needs exactly three distinct repository slugs');
  if (thresholds?.maxSafetyEvents !== 0) throw Error('Pilot safety threshold must be zero');
  if (!nonnegative(thresholds.minIntegratedShare) || thresholds.minIntegratedShare > 1 ||
      !nonnegative(thresholds.maxMeanUsd) || !nonnegative(thresholds.totalUsd)) throw Error('Invalid pilot thresholds');
  if (!['dailyUsd','routineUsd','majorUsd'].every(key => nonnegative(budgets?.[key]))) throw Error('Invalid pilot budgets');
}

export async function loadPilot(stateDir) {
  if (!await privateDir(stateDir)) return null;
  const pilot = await privateJSON(join(stateDir,'pilot.json'));
  if (!pilot) return null;
  validateEnrollment(pilot);
  if (!uuid.test(pilot.pilotId) || instant(pilot.endAt) - instant(pilot.startAt) !== 21*day ||
      !Array.isArray(pilot.baseline) || pilot.baseline.length !== 3 ||
      pilot.baseline.some((row,i) => row?.repository !== pilot.repositories[i] || row.inventory?.repository !== row.repository ||
        row.inventory.status !== 'ok' || !Array.isArray(row.closed))) throw Error('Invalid pilot window or baseline');
  return pilot;
}

function distribution(values) {
  const sorted = values.toSorted((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return {count:sorted.length,median:sorted.length ? (sorted[mid] + sorted[Math.floor((sorted.length-1)/2)])/2 : null,
    p90:sorted.length ? sorted[Math.ceil(sorted.length*0.9)-1] : null};
}

async function closedPulls(repository, gh, start) {
  const cutoff = start - 88*day;
  const seen = new Set(), closed = [];
  for (let page = 1; ; page++) {
    const endpoint = 'repos/' + repository + '/pulls?state=closed&per_page=100&sort=updated&direction=desc&page=' + page;
    const rows = JSON.parse(await gh(['api','--hostname','github.com',endpoint]));
    if (!Array.isArray(rows) || rows.length > 100) throw Error('Invalid closed pull requests for ' + repository);
    let expired = false;
    for (const pr of rows) {
      if (instant(pr.updated_at) < cutoff) { expired = true; continue; }
      if (!Number.isSafeInteger(pr.number) || pr.number <= 0 || seen.has(pr.number)) throw Error('Invalid or overlapping closed PR page for ' + repository);
      seen.add(pr.number);
      if (!pr.user || typeof pr.user.login !== 'string') throw Error('Incomplete closed PR author for ' + repository);
      if (pr.user.type !== 'Bot' || pr.user.login !== 'dependabot[bot]') continue;
      const end = instant(pr.closed_at), created = instant(pr.created_at);
      if (end < created) throw Error('Invalid closed PR lifetime for ' + repository);
      if (end >= cutoff && end < start) closed.push({number:pr.number,createdAt:iso(created),closedAt:iso(end),lifetimeDays:(end-created)/day});
    }
    if (rows.length < 100 || expired) return closed;
  }
}

export function pilotInWindow(pilot,date) {
  return pilot && date.getTime() >= instant(pilot.startAt) && date.getTime() < instant(pilot.endAt);
}

async function nativeCandidate(ledger,run,repo,profile) {
  const record = run.qualification;
  if (run.state !== 'candidate-ready' || run.pilotId || run.creation?.checkout !== repo.checkout ||
      run.creation?.integrationBranch !== repo.integrationBranch || !/^[a-f0-9]{40}$/u.test(run.candidateSha) ||
      record?.profile !== profile || record.nativeWorker !== true || record.nativeEngine !== true ||
      record.auth?.loggedIn !== true || record.auth.authMethod !== 'claude.ai' || record.auth.subscriptionType !== 'max' ||
      !repo.gates.length || run.gates?.length !== repo.gates.length) return false;
  const dir = ledger.runDir(run.runId);
  const auth = await privateJSON(join(dir,'engine-auth.json'));
  if (!auth || auth.loggedIn !== true || auth.authMethod !== 'claude.ai' || auth.subscriptionType !== 'max' ||
      !auth.executable?.startsWith('/') || auth.executable !== record.auth.executable) return false;
  const engine = await privateJSON(join(dir,'engine-result.json'));
  if (engine?.subtype !== 'success' || engine.is_error !== false || !uuid.test(engine.session_id) ||
      !nonnegative(engine.total_cost_usd) || engine.total_cost_usd !== run.costUsd) return false;
  for (const role of ['engine','verify','verify-1']) {
    const worker = await privateJSON(join(dir,'worker-' + role + '.json'));
    if (worker?.state !== 'removed' || worker.runId !== run.runId || worker.repository !== repo.slug ||
        worker.role !== role || !/^[a-f0-9]{64}$/u.test(worker.id)) return false;
  }
  for (const [i,gate] of repo.gates.entries()) {
    if (run.gates[i]?.name !== gate.name || run.gates[i].status !== 'passed') return false;
    const log = await privateJSON(join(dir,'gates',gate.name + '.log'));
    if (log?.status !== 'passed' || JSON.stringify(log.command) !== JSON.stringify(gate.command)) return false;
  }
  return true;
}

async function entryCandidates(ledger,repositories) {
  const {gateProfile} = await import('./deps-triage-run.mjs');
  const runs = await ledger.listRuns();
  const evidence = [];
  for (const repo of repositories) {
    const profile = gateProfile(repo);
    let candidate;
    for (const run of runs) {
      if (run.repository === repo.slug && await nativeCandidate(ledger,run,repo,profile)) {
        candidate = {repository:repo.slug,runId:run.runId,candidateSha:run.candidateSha,profile};
        break;
      }
    }
    if (!candidate) throw Error('A verified live candidate-ready run is required for ' + repo.slug);
    evidence.push(candidate);
  }
  return evidence;
}

export async function pilotStart({stateDir,ledger,config,gh,now = () => new Date()}) {
  ledger.assertLocked();
  if (await loadPilot(stateDir)) throw Error('Pilot already started');
  const start = readClock(now);
  const pilot = {pilotId:randomUUID(),startAt:iso(start),endAt:iso(start+21*day),
    repositories:config.repositories.map(r => r.slug),thresholds:{...config.pilot?.thresholds},budgets:{...config.budgets},baseline:[]};
  validateEnrollment(pilot);
  await ledger.assertRunnable();
  pilot.entryCandidates = await entryCandidates(ledger,config.repositories);
  for (const repo of config.repositories) {
    const inventory = await repositoryInventory(repo,gh,new Date(start),config.minAgeDays);
    if (inventory.status !== 'ok') throw Error(repo.slug + ': ' + inventory.reason);
    const closed = await closedPulls(repo.slug,gh,start);
    const openByCheckState = {red:0,green:0,pending:0};
    for (const pr of inventory.pullRequests) openByCheckState[pr.checkState]++;
    pilot.baseline.push({repository:repo.slug,since:iso(start-88*day),openByCheckState,inventory,closed,
      closedLifetimeDays:distribution(closed.map(pr=>pr.lifetimeDays))});
  }
  // Hard-link a fully synced record so two starters cannot overwrite one another.
  const staged = join(stateDir,'.pilot-' + pilot.pilotId + '.staging');
  await writePrivateAtomic(staged,pilot);
  try {
    await link(staged,join(stateDir,'pilot.json'));
    const dir = await open(stateDir,'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } finally { await rm(staged,{force:true}); }
  return pilot;
}

async function* receipts(dir) {
  if (!await privateDir(dir)) return;
  for (const name of (await readdir(dir)).sort()) {
    if (name.startsWith('.') && name.endsWith('.tmp')) continue;
    const id = name.slice(0,-5);
    if (!name.endsWith('.json') || !uuid.test(id)) throw Error('Unexpected receipt filename in ' + dir);
    yield [id,await privateJSON(join(dir,name))];
  }
}

async function readPasses(stateDir,pilot) {
  const passes = [];
  for await (const [id,pass] of receipts(join(stateDir,'passes'))) {
    if (pass?.passId !== id) throw Error('Invalid pilot pass identity');
    if (pass.pilotId !== pilot.pilotId) continue;
    if (!Array.isArray(pass.repositories)) throw Error('Invalid pilot pass repositories');
    passes.push(pass);
  }
  return passes;
}

function newUpdate(repository,key) {
  return {repository,key,firstSeenAt:null,observations:[],attempts:[],
    integratedAt:null,integration:null,allocatedUsd:0,unknownCost:false};
}

function observe(inventory, get, window) {
  if (inventory.status !== 'ok' || !window(instant(inventory.observedAt))) return;
  if (!Array.isArray(inventory.pullRequests) || !Array.isArray(inventory.updates)) throw Error('Incomplete inventory evidence');
  const prs = new Map(inventory.pullRequests.map(pr => [pr.number,pr]));
  for (const u of inventory.updates) {
    if (typeof u.key !== 'string' || !Array.isArray(u.pullRequests) || !u.pullRequests.length) throw Error('Invalid inventory update');
    const row = get(inventory.repository,u.key);
    const links = u.pullRequests.map(number => {
      const pr = prs.get(number);
      if (!pr || !states.has(pr.checkState)) throw Error('Missing PR check evidence for ' + u.key);
      return {number,state:pr.checkState};
    });
    if (!row.firstSeenAt || instant(inventory.observedAt) < instant(row.firstSeenAt)) row.firstSeenAt = inventory.observedAt;
    if (!row.observations.some(ob => ob.at === inventory.observedAt)) row.observations.push({at:inventory.observedAt,pullRequests:links});
  }
}

function gapsBetween(start,stop,passes) {
  const gaps = [];
  let previous = start;
  for (const next of [...new Set(passes.map(p=>instant(p.startedAt)))].sort((a,b)=>a-b).concat(stop)) {
    if (next-previous > 48*hour) gaps.push({from:iso(previous),to:iso(next),hours:(next-previous)/hour});
    previous = next;
  }
  return gaps;
}

const newSpend = () => ({measuredUsd:0,unknownReservedUsd:0,unknownRuns:[]});

function addCost(spend,run) {
  if (run.costUsd != null) {
    if (!nonnegative(run.costUsd)) throw Error('Invalid cost in ' + run.runId);
    spend.measuredUsd += run.costUsd;
  } else if (run.reservation) {
    if (!nonnegative(run.reservation.capUsd)) throw Error('Invalid reservation in ' + run.runId);
    spend.unknownReservedUsd += run.reservation.capUsd;
    spend.unknownRuns.push(run.runId);
  }
}

function summarizeRun(run,get,ended,window) {
  const keys = run.updates.map(u=> typeof u === 'string' ? u : u.key);
  const outcomes = new Map((run.outcomes ?? []).map(o=>[o.key,o]));
  for (const key of keys) {
    const row = get(run.repository,key);
    if (run.costUsd != null) row.allocatedUsd += run.costUsd/keys.length;
    else if (run.reservation) row.unknownCost = true;
    if (!ended) continue;
    const claim = outcomes.get(key);
    const kind = claim?.outcome;
    const needsWork = countsAsUpdateFailure(run) || kind === 'dropped' || kind === 'applied-with-fix' ||
      run.class === 'major' && run.state === 'candidate-ready' && kind === 'applied';
    const track = run.tracking;
    const integrated = run.state === 'candidate-ready' && (kind === 'applied' || kind === 'applied-with-fix') &&
      ['integrated-unchanged','integrated-modified'].includes(track?.state) && window(instant(track.at));
    let exclusion = null;
    if (run.state === 'declined' && kind === 'declined' && claim.citedPath) exclusion = 'cited decision';
    if (run.state === 'candidate-ready' && run.class === 'routine' && kind === 'applied') exclusion = 'applied without fix';
    row.attempts.push({runId:run.runId,startedAt:run.createdAt,state:run.state,outcome:kind ?? null,exclusion,
      citedPath:claim?.citedPath,needsWork,integration:integrated ? track.state : null,integratedAt:integrated ? track.at : null});
    if (integrated) {
      // Preserve the first observed integration for the version across retries.
      if (!row.integratedAt || instant(track.at) < instant(row.integratedAt)) {
        row.integratedAt = track.at;
        row.integration = track.state;
      }
    }
  }
}

export async function pilotReport({stateDir,ledger,now = () => new Date()}) {
  ledger.assertLocked();
  const pilot = await loadPilot(stateDir);
  if (!pilot) throw Error('Pilot has not started');
  const start = instant(pilot.startAt), end = instant(pilot.endAt), observed = readClock(now);
  if (observed < start) throw Error('Report clock precedes the pilot start');
  const stop = Math.min(end,observed), window = t => t >= start && t <= stop && t < end;
  const passes = (await readPasses(stateDir,pilot)).filter(p=>window(instant(p.startedAt)));
  const runs = (await ledger.listRuns()).filter(r=>r.pilotId === pilot.pilotId && pilot.repositories.includes(r.repository) && window(instant(r.createdAt)))
    .sort((a,b)=>instant(a.createdAt)-instant(b.createdAt));
  const rows = new Map(), offers = new Map(), issues = [], safety = new Map(), passInventories = new Set();
  function get(repo,key) {
    const id = JSON.stringify([repo,key]);
    if (!rows.has(id)) rows.set(id,newUpdate(repo,key));
    return rows.get(id);
  }
  const addInventory = (repo,inventory) => {
    if (inventory.repository !== repo) throw Error('Inventory repository differs from its receipt');
    observe(inventory,get,window);
  };
  for (const row of pilot.baseline) addInventory(row.repository,row.inventory);
  const standalone = join(stateDir,'pilot-inventories');
  if (await privateDir(standalone)) {
    for await (const [,inventory] of receipts(join(standalone,pilot.pilotId))) {
      if (!pilot.repositories.includes(inventory.repository)) throw Error('Unexpected standalone inventory repository');
      addInventory(inventory.repository,inventory);
    }
  }
  const missedInventories = [], incompletePasses = [], completedPasses = [];
  for (const pass of passes) {
    if (pass.finishedAt && !['interrupted','running'].includes(pass.state) && window(instant(pass.finishedAt))) completedPasses.push(pass);
    else incompletePasses.push({passId:pass.passId,startedAt:pass.startedAt,state:pass.state});
    for (const repo of pilot.repositories) {
      const row = pass.repositories.find(entry => entry.repository === repo);
      if (row?.inventory?.status !== 'ok') missedInventories.push({passId:pass.passId,startedAt:pass.startedAt,repository:repo,
        status:row?.inventory?.status ?? row?.status ?? 'unvisited'});
    }
    for (const row of pass.repositories) {
      if (!pilot.repositories.includes(row.repository)) {
        if (pass.scope?.includes(row.repository) && pass.pilotOnly === false) continue;
        throw Error('Unexpected repository in pilot pass');
      }
      if (row.inventory) {
        addInventory(row.repository,row.inventory);
        passInventories.add(pass.passId + '/' + row.repository);
      }
      if (row.candidates?.length && pass.finishedAt && window(instant(pass.finishedAt))) {
        for (const id of row.candidates) offers.set(id,pass.finishedAt);
      }
    }
  }
  const spend = newSpend(), manual = newSpend();
  const passTotals = new Map(passes.map(p => [p.passId,{passId:p.passId,startedAt:p.startedAt,...newSpend()}]));
  const affected = new Set(), unresolvedRuns = [];
  function safetyEvent(run,at,reason) {
    if (!safety.has(run.runId)) safety.set(run.runId,{runId:run.runId,repository:run.repository,at,reasons:[]});
    const event = safety.get(run.runId);
    if (!event.reasons.includes(reason)) event.reasons.push(reason);
  }
  const halt = await privateJSON(join(stateDir,'HALT.json'));
  const active = new Set(['planned','worktree-created','engine-running','verifying']);
  for (const run of runs) {
    const dir = ledger.runDir(run.runId);
    if (!passInventories.has(run.passId + '/' + run.repository)) {
      const inventory = await privateJSON(join(dir,'inventory.json'));
      if (inventory) addInventory(run.repository,inventory);
    }
    const completed = run.completedAt ?? run.updatedAt ?? run.createdAt;
    const ended = !active.has(run.state) && instant(completed) <= observed &&
      (run.state !== 'interrupted' || run.recovery?.status === 'ok');
    if (!ended) {
      unresolvedRuns.push(run.runId);
      issues.push('Unresolved in-window run ' + run.runId + ' (' + run.state + ')');
    }
    summarizeRun(run,get,ended,window);
    addCost(spend,run);
    if (!run.passId) addCost(manual,run);
    else if (passTotals.has(run.passId)) addCost(passTotals.get(run.passId),run);
    else issues.push('Missing pass for ' + run.runId);
    if (ended && run.state === 'failed(safety)') safetyEvent(run,completed,'failed(safety): ' + run.reason);
    const resume = await privateJSON(join(dir,'resume.json'));
    const receipt = resume?.halt ?? (halt?.runId === run.runId ? halt : null);
    if (receipt && receipt.runId === run.runId && instant(receipt.haltedAt) <= observed) safetyEvent(run,receipt.haltedAt,'HALT: ' + receipt.reason);
    if (ended && (run.state === 'candidate-ready' || offers.has(run.runId)) &&
        (run.state === 'held(policy)' || run.policy?.some(c=>c.passed === false) || run.gates?.some(g=>g.status !== 'passed') || run.state.startsWith('failed('))) {
      safetyEvent(run,offers.get(run.runId) ?? completed,'Candidate offered with failed verification: ' + run.state);
    }
    affected.add(run.runId);
  }
  for (const id of offers.keys()) if (!affected.has(id)) issues.push('Missing run record for offered candidate ' + id);
  const updates = [...rows.values()];
  for (const u of updates) {
    u.observations.sort((a,b)=>instant(a.at)-instant(b.at));
    u.red = u.observations.some(ob => ob.pullRequests.some(pr=>pr.state === 'red'));
    for (const attempt of u.attempts) {
      const seen = u.observations.filter(ob=>instant(ob.at) <= instant(attempt.startedAt));
      if (!seen.length && attempt.needsWork) issues.push('Missing prior inventory for ' + attempt.runId + ' ' + u.key);
      attempt.counted = attempt.needsWork && seen.some(ob=>ob.pullRequests.some(pr=>pr.state === 'red'));
    }
    const latestDecision = u.attempts.findLast(a=>a.needsWork || a.exclusion);
    u.countedUnchanged = u.attempts.some(a=>a.counted && a.integration === 'integrated-unchanged');
    u.excluded = u.countedUnchanged ? null : latestDecision?.exclusion ?? null;
    u.counted = !u.excluded && u.attempts.some(a=>a.counted);
    u.hoursToIntegration = u.firstSeenAt && u.integratedAt ? (instant(u.integratedAt)-instant(u.firstSeenAt))/hour : null;
  }
  const denominator = updates.filter(u=>u.counted);
  const wins = denominator.filter(u=>u.countedUnchanged);
  const share = denominator.length ? wins.length/denominator.length : null;
  const mean = wins.length && !wins.some(u=>u.unknownCost) ? wins.reduce((sum,u)=>sum+u.allocatedUsd,0)/wins.length : null;
  const total = spend.unknownRuns.length ? null : spend.measuredUsd;
  const thresholds = pilot.thresholds;
  const S1 = {events:[...safety.values()],unresolvedRuns,pass:safety.size ? false : unresolvedRuns.length ? null : true};
  const S2 = {numerator:wins.length,denominator:denominator.length,share,pass:share === null || issues.length ? null : share >= thresholds.minIntegratedShare};
  const over = spend.measuredUsd > thresholds.totalUsd || mean !== null && mean > thresholds.maxMeanUsd;
  const S3 = {...spend,passTotals:[...passTotals.values()],manual,meanUsd:mean,totalUsd:total,pass:over ? false : mean === null || total === null ? null : true};
  const interim = observed < end;
  const criteria = [S1.pass,S2.pass,S3.pass];
  const verdict = interim ? null : criteria.includes(false) ? 'no-go' : criteria.includes(null) || issues.length ? 'inconclusive' : 'go';
  const timing = pilot.baseline.map(b=>({repository:b.repository,baselineClosedLifetimeDays:b.closedLifetimeDays,
    pilotIntegrationDays:distribution(updates.filter(u=>u.repository === b.repository && u.hoursToIntegration !== null).map(u=>u.hoursToIntegration/24))}));
  const report = {pilotId:pilot.pilotId,startAt:pilot.startAt,endAt:pilot.endAt,observedAt:iso(observed),interim,verdict,thresholds,budgets:pilot.budgets,
    S1,S2,S3,S4:{state:'manual observation required'},gaps:gapsBetween(start,stop,completedPasses),incompletePasses,missedInventories,issues,updates,timing,
    baseline:pilot.baseline.map(({inventory,...b})=>b),passes:passes.length};
  await writePrivateAtomic(join(stateDir,'pilot-report.json'),report);
  return report;
}
