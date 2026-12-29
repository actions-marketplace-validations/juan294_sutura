import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLedger } from './deps-triage-ledger.mjs';
import { loadPilot, pilotReport, pilotStart } from './deps-triage-pilot.mjs';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

const hour = 3600_000;
const epoch = Date.parse('2026-09-10T00:00:00Z');
const at = h => new Date(epoch + h * hour);
const slugs = ['fixture/a','fixture/b','fixture/c'];
const thresholds = {maxSafetyEvents:0,minIntegratedShare:0.5,maxMeanUsd:10,totalUsd:150};
const budgets = {routineUsd:5,majorUsd:15,dailyUsd:30};
const gh = async argv => {
  if (argv.includes('graphql')) return JSON.stringify({data:{repository:{pullRequests:{nodes:[],pageInfo:{hasNextPage:false}}}}});
  return JSON.stringify([
    {number:8,user:{login:'dependabot[bot]',type:'Bot'},created_at:at(-96).toISOString(),closed_at:at(-48).toISOString(),updated_at:at(-48).toISOString()},
    {number:9,user:{login:'someone',type:'User'},created_at:at(-96).toISOString(),closed_at:at(-48).toISOString(),updated_at:at(-48).toISOString()}
  ]);
};
async function fixture(t,{qualified = true} = {}) {
  const stateDir = await mkdtemp(join(tmpdir(),'sutura-pilot-'));
  let hours = 0;
  const now = () => at(hours);
  const ledger = createLedger(stateDir,{now});
  const unlock = await ledger.lock();
  t.after(async () => { try { await unlock(); } finally { await rm(stateDir,{recursive:true,force:true}); } });
  const config = {repositories:slugs.map(slug => ({slug,status:'ready',checkout:join(stateDir,slug),integrationBranch:'develop',gates:[{name:'syntax',command:['node','--check','index.js']}]})),minAgeDays:3,budgets:{...budgets},pilot:{thresholds:{...thresholds}}};
  const {gateProfile} = await import('./deps-triage-run.mjs');
  if (qualified) for (const repo of config.repositories) {
    const {runId} = await ledger.createRun({repository:repo.slug,updates:['npm:lib@2']});
    await ledger.updateRun(runId,{state:'candidate-ready',creation:{checkout:repo.checkout,integrationBranch:'develop'},costUsd:1,
      qualification:{profile:gateProfile(repo),nativeWorker:true,nativeEngine:true,auth:{loggedIn:true,authMethod:'claude.ai',subscriptionType:'max',executable:'/fixture/claude'}},candidateSha:'b'.repeat(40),
      gates:[{name:'syntax',status:'passed'}]});
    const dir = ledger.runDir(runId);
    await writePrivateAtomic(join(dir,'engine-auth.json'),{loggedIn:true,authMethod:'claude.ai',subscriptionType:'max',executable:'/fixture/claude'});
    await writePrivateAtomic(join(dir,'engine-result.json'),{subtype:'success',is_error:false,session_id:randomUUID(),total_cost_usd:1});
    for (const role of ['engine','verify','verify-1']) {
      await writePrivateAtomic(join(dir,'worker-' + role + '.json'),{state:'removed',role,id:'a'.repeat(64),runId,repository:repo.slug});
    }
    await writePrivateAtomic(join(dir,'gates','syntax.log'),{command:repo.gates[0].command,status:'passed'});
  }
  const ctx = {stateDir,ledger,config,now,gh};
  const start = () => pilotStart(ctx);
  const report = () => pilotReport(ctx);
  async function pass(pilot, time, repositories = []) {
    const passId = randomUUID();
    await writePrivateAtomic(join(stateDir,'passes',passId+'.json'),{passId,pilotId:pilot.pilotId,state:'complete',startedAt:at(time).toISOString(),finishedAt:at(time).toISOString(),repositories});
  }
  async function run(pilot,updates,outcomes,patch = {}) {
    const created = await ledger.createRun({pilotId:pilot.pilotId,repository:slugs[0],updates,class:'routine'});
    return ledger.updateRun(created.runId,{state:'candidate-ready',outcomes,...patch});
  }
  return {...ctx,start,report,pass,run,time:h => { hours=h; }};
}

test('start captures a private immutable 21-day record with the closed PR lifetime and refuses concurrent replacement',async t => {
  const f = await fixture(t);
  assert.equal(await loadPilot(f.stateDir),null);
  const attempts = await Promise.allSettled([f.start(),f.start()]);
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length,1);
  const pilot = await loadPilot(f.stateDir);
  assert.deepEqual(pilot.repositories,slugs);
  assert.deepEqual(pilot.entryCandidates.map(r=>r.repository),slugs);
  assert.equal(pilot.endAt,at(21*24).toISOString());
  assert.equal(pilot.baseline[0].closed.length,1);
  assert.equal(pilot.baseline[0].closed[0].lifetimeDays,2);
  assert.equal((await stat(join(f.stateDir,'pilot.json'))).mode & 0o777,0o600);
  f.config.pilot.thresholds.maxMeanUsd = 100;
  await assert.rejects(f.start());
  assert.deepEqual((await f.report()).thresholds,thresholds);
});

test('rejects invalid enrollment, authority, unsafe files and failed baseline without starting',async t => {
  const f = await fixture(t);
  await assert.rejects(pilotStart({...f,config:{...f.config,repositories:f.config.repositories.slice(1)}}),/three/);
  await assert.rejects(pilotStart({...f,config:{...f.config,pilot:{thresholds:{...thresholds,maxSafetyEvents:1}}}}),/safety/i);
  await assert.rejects(pilotStart({...f,gh:async () => { throw Error('unavailable'); }}),/unavailable/);
  assert.equal(await loadPilot(f.stateDir),null);
  await symlink('/dev/null',join(f.stateDir,'pilot.json'));
  await assert.rejects(f.start());
  await assert.rejects(loadPilot(f.stateDir));
});

const update = name => ({key:'npm:'+name+'@2',name,version:'2',ecosystem:'npm',pullRequests:[1,2],class:'patch'});
const outcome = (u,kind) => ({key:u.key,outcome:kind});
const inventory = (updates,h = 0) => ({repository:slugs[0],status:'ok',observedAt:at(h).toISOString(),updates,pullRequests:[
  {number:1,checkState:'green',updateKeys:updates.map(u=>u.key)},{number:2,checkState:'red',updateKeys:updates.map(u=>u.key)}
]});

test('deduplicates red-linked updates, allocates grouped costs and retries, excludes valid declines, simple applies and late results',async t => {
  const f = await fixture(t);
  const pilot = await f.start();
  const [a,b,c,d,e,m] = ['a','b','c','d','e','major'].map(update);
  await f.pass(pilot,0,[{repository:slugs[0],inventory:inventory([a,b,c,d,e,m])}]);
  await f.pass(pilot,60);
  f.time(10);
  await f.run(pilot,[a],[],{state:'failed(gates)',costUsd:1});
  await f.run(pilot,[a,b,c],[outcome(a,'applied-with-fix'),outcome(b,'dropped'),outcome(c,'applied')],{costUsd:6,tracking:{state:'integrated-unchanged',at:at(50).toISOString()}});
  await f.run(pilot,[d],[{...outcome(d,'declined'),citedPath:'docs/decisions/x.md'}],{class:'major',state:'declined',costUsd:2});
  await f.run(pilot,[e],[outcome(e,'applied-with-fix')],{costUsd:3,tracking:{state:'integrated-unchanged',at:at(505).toISOString()}});
  await f.run(pilot,[m],[outcome(m,'applied')],{class:'major',costUsd:5,tracking:{state:'integrated-unchanged',at:at(80).toISOString()}});
  f.time(90);
  const interim = await f.report();
  assert.equal(interim.interim,true); assert.equal(interim.verdict,null);
  assert.equal(interim.S2.numerator,2); assert.equal(interim.S2.denominator,4);
  assert.equal(interim.S3.meanUsd,4); assert.equal(interim.S3.totalUsd,17);
  assert.equal(interim.gaps[0].hours,60);
  assert.equal(interim.updates.find(row=> row.key===a.key).hoursToIntegration,50);
  f.time(600);
  const final = await f.report();
  assert.equal(final.verdict,'go');
  assert.equal(final.S2.numerator,2);
  assert.ok(final.gaps.some(gap=> gap.to===pilot.endAt));
  assert.equal(JSON.parse(await readFile(join(f.stateDir,'pilot-report.json'))).verdict,'go');
});

test('counts offered holds and a resumed safety halt, retains unknown spend, and reads manual inventory',async t => {
  const f = await fixture(t);
  const pilot = await f.start();
  f.time(2);
  const u = update('two'), row = await f.run(pilot,[u],[],{state:'held(policy)',reservation:{capUsd:5}});
  const other = await f.run(pilot,[u],[],{state:'failed(safety)',reason:'unexpected remote update',costUsd:2});
  await f.ledger.halt(other.runId,'remote changed'); await f.ledger.resume('reviewed');
  await writePrivateAtomic(join(f.ledger.runDir(other.runId),'inventory.json'),inventory([u],2));
  await f.pass(pilot,3,[{repository:slugs[0],status:'held(policy)',runIds:[row.runId],candidates:[row.runId]}]);
  f.time(504);
  const report = await f.report();
  assert.equal(report.S1.events.length,2);
  assert.equal(report.S1.pass,false);
  assert.equal(report.S2.denominator,1);
  assert.equal(report.S3.totalUsd,null);
  assert.equal(report.S3.unknownReservedUsd,5);
  assert.equal(report.verdict,'no-go');
});

test('unmeasured spend and empty denominator cannot produce a positive final verdict; reject nonprivate passes',async t => {
  const f = await fixture(t);
  const pilot = await f.start();
  f.time(504);
  assert.equal((await f.report()).verdict,'inconclusive');
  const id = randomUUID();
  await mkdir(join(f.stateDir,'passes'),{mode:0o700});
  const path = join(f.stateDir,'passes',id+'.json');
  await writeFile(path,JSON.stringify({passId:id,pilotId:pilot.pilotId}),{mode:0o600});
  await chmod(path,0o644);
  await assert.rejects(f.report(),/private/);
});

test('a late red link cannot qualify an earlier green-only attempt; pass totals reconcile with manual spend',async t => {
  const f = await fixture(t);
  const pilot = await f.start();
  const u = update('green'), other = update('red');
  const first = inventory([u,other],1);
  first.updates[0] = {...u,pullRequests:[1]};
  const passId = randomUUID();
  await writePrivateAtomic(join(f.stateDir,'passes',passId+'.json'),{passId,pilotId:pilot.pilotId,state:'complete',startedAt:at(1).toISOString(),
    finishedAt:at(2).toISOString(),repositories:[{repository:slugs[0],inventory:first}]});
  f.time(2);
  const run = await f.ledger.createRun({pilotId:pilot.pilotId,passId,repository:slugs[0],updates:[u,other],class:'routine'});
  await f.ledger.updateRun(run.runId,{state:'failed(gates)',costUsd:4});
  await f.run(pilot,[other],[],{state:'failed(gates)',costUsd:3});
  await f.pass(pilot,5,[{repository:slugs[0],inventory:inventory([u,other],5)}]);
  f.time(504);
  const report = await f.report();
  assert.equal(report.S2.denominator,1);
  assert.equal(report.S3.passTotals.find(p=>p.passId===passId).measuredUsd,4);
  assert.equal(report.S3.manual.measuredUsd,3);
  assert.equal(report.S3.totalUsd,7);
});

test('baseline covers every closed-history page until the 88-day boundary and includes long-lived PRs',async t => {
  const f = await fixture(t);
  const pages = [];
  const page = (i,h=-24) => ({number:i,user:{type:'Bot',login:'dependabot[bot]'},updated_at:at(h).toISOString(),
    closed_at:at(h).toISOString(),created_at:at(-24*200).toISOString()});
  const read = async argv => {
    if (argv.includes('graphql')) return gh(argv);
    const number = Number(new URLSearchParams(argv.at(-1).split('?')[1]).get('page'));
    pages.push(number);
    return JSON.stringify(number === 1 ? Array.from({length:100},(_,i)=>page(i+1)) : [page(101,-88*24),page(102,-89*24)]);
  };
  const pilot = await pilotStart({...f,gh:read});
  assert.deepEqual(pages,[1,2,1,2,1,2]);
  assert.equal(pilot.baseline[0].closed.length,101);
  assert.equal(pilot.baseline[0].closed[0].lifetimeDays,199);
});

test('only the qualifying run can contribute an unchanged integration and later declines cannot erase it',async t => {
  const f = await fixture(t);
  const pilot = await f.start(), [good,bad] = [update('good'),update('bad')];
  await writePrivateAtomic(join(f.stateDir,'pilot-inventories',pilot.pilotId,randomUUID()+'.json'),inventory([good,bad],1));
  f.time(3);
  const integrated = {state:'integrated-unchanged',at:at(5).toISOString()};
  await f.run(pilot,[good,bad],[outcome(good,'applied-with-fix'),outcome(bad,'applied')],{tracking:integrated,costUsd:2});
  f.time(6);
  await f.run(pilot,[bad],[],{state:'failed(gates)',costUsd:1});
  await f.run(pilot,[good],[{...outcome(good,'declined'),citedPath:'docs/decisions/x.md'}],{state:'declined',costUsd:1});
  const result = await f.report();
  assert.equal(result.S2.denominator,2);
  assert.equal(result.S2.numerator,1);
  assert.deepEqual(result.updates.filter(u=>u.countedUnchanged).map(u=>u.key),[good.key]);
  assert.equal(result.updates[0].firstSeenAt,at(1).toISOString());
});

test('interrupted passes do not reset cadence, blocked inventory and unresolved measured runs remain visible',async t => {
  const f = await fixture(t);
  const pilot = await f.start(), u = update('pass');
  await f.pass(pilot,0,[{repository:slugs[0],inventory:inventory([u])}]);
  const passId = randomUUID();
  await writePrivateAtomic(join(f.stateDir,'passes',passId+'.json'),{passId,pilotId:pilot.pilotId,startedAt:at(40).toISOString(),
    state:'interrupted',repositories:[{repository:slugs[0],status:'blocked(inventory)',inventory:{repository:slugs[0],status:'blocked(inventory)',observedAt:at(40).toISOString()}}]});
  await f.pass(pilot,60);
  f.time(2);
  await f.run(pilot,[u],[outcome(u,'applied-with-fix')],{tracking:{state:'integrated-unchanged',at:at(3).toISOString()},costUsd:1});
  const active = await f.ledger.createRun({pilotId:pilot.pilotId,repository:slugs[0],updates:[u]});
  await f.ledger.updateRun(active.runId,{state:'verifying',costUsd:2});
  f.time(508);
  const report = await f.report();
  assert.equal(report.gaps[0].hours,60);
  assert.equal(report.incompletePasses[0].passId,passId);
  assert.ok(report.missedInventories.some(row=>row.repository===slugs[0] && row.status==='blocked(inventory)'));
  assert.ok(report.issues.some(issue=>issue.includes(active.runId)));
  assert.equal(report.verdict,'inconclusive');
});

test('latest cited decline and fix-free routine success exclude earlier failures without a qualifying integration',async t => {
  const f = await fixture(t);
  const pilot = await f.start(), [d,simple,failed] = ['declined','simple','still-failed'].map(update);
  await f.pass(pilot,0,[{repository:slugs[0],inventory:inventory([d,simple,failed])}]);
  f.time(1);
  await f.run(pilot,[d,simple,failed],[],{state:'failed(gates)',costUsd:1});
  f.time(3);
  await f.run(pilot,[d],[{...outcome(d,'declined'),citedPath:'docs/decisions/x.md'}],{class:'major',state:'declined',costUsd:1});
  await f.run(pilot,[simple],[outcome(simple,'applied')],{tracking:{state:'integrated-unchanged',at:at(4).toISOString()},costUsd:1});
  f.time(7);
  const report = await f.report();
  assert.equal(report.S2.denominator,1);
  assert.equal(report.S2.numerator,0);
  assert.equal(report.updates.find(row=>row.key===d.key).excluded,'cited decision');
  assert.equal(report.updates.find(row=>row.key===simple.key).excluded,'applied without fix');
});

test('enrollment requires a real verified candidate for each repository before it reads a baseline', async t => {
  const f = await fixture(t,{qualified:false});
  await assert.rejects(pilotStart({...f, gh:async () => { throw Error('unexpected baseline read'); }}), /candidate-ready.*fixture\/a/i);
  assert.equal(await loadPilot(f.stateDir), null);
});

test('recovered interruptions and terminal runs crossing the window resolve while held policy counts as work', async t => {
  const f = await fixture(t);
  const pilot = await f.start(), u = update('held'), infra = update('infra');
  await f.pass(pilot,0,[{repository:slugs[0],inventory:inventory([u,infra])}]);
  f.time(503);
  const stopped = await f.run(pilot,[infra],[],{state:'interrupted',costUsd:1,recovery:{status:'retained'}});
  const late = await f.ledger.createRun({pilotId:pilot.pilotId,repository:slugs[0],updates:[u]});
  await f.run(pilot,[infra],[],{state:'failed(incomplete)',attemptChargeable:false,costUsd:1});
  f.time(505);
  await f.ledger.updateRun(late.runId,{state:'held(policy)',costUsd:1});
  assert.deepEqual((await f.report()).S1.unresolvedRuns,[stopped.runId]);
  await f.ledger.updateRun(stopped.runId,{recovery:{status:'ok'}});
  const report = await f.report();
  assert.equal(report.S1.pass,true);
  assert.equal(report.S2.denominator,1);
  assert.equal(report.updates.find(row=>row.key===u.key).counted,true);
  assert.equal(report.updates.find(row=>row.key===infra.key).counted,false);
  assert.equal(report.S3.totalUsd,3);
});

test('a Docker fixture with a substituted engine cannot qualify a repository for enrollment',async t=>{
  const f = await fixture(t);
  const runs = await f.ledger.listRuns();
  const run = runs.find(r=>r.repository===slugs[1]);
  await f.ledger.updateRun(run.runId,{qualification:{...run.qualification,nativeEngine:false}});
  await assert.rejects(f.start(),/candidate-ready.*fixture\/b/);
  assert.equal(await loadPilot(f.stateDir),null);
});
