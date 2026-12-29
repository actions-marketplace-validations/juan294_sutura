import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLedger} from './deps-triage-ledger.mjs';
import {runAll,pilotBudgetRemaining} from './deps-triage-pass.mjs';

async function fixture(t) {
  const stateDir=await mkdtemp(join(tmpdir(),'sutura-pass-'));
  const now=() => new Date('2026-12-11T09:00:00Z');
  const ledger=createLedger(stateDir,{now});
  const release=await ledger.lock();
  t.after(async () => { try { await release(); } finally { await rm(stateDir,{recursive:true,force:true}); } });
  const config={repositories:['one','two','three'].map(name=>({slug:'example/'+name})),budgets:{dailyUsd:12,routineUsd:8,majorUsd:10}};
  const events=[];
  const dependencies={
    reconcile:async()=>{}, track:async()=>{events.push('track');return [];},
    inventory:async(repo)=>({repository:repo.slug,status:repo.slug.endsWith('two')?'blocked(inventory)':'ok',updates:[],pullRequests:[],observedAt:now().toISOString()}),
    run:async({repo,inventory,ledger,passId,pilotId})=>{
      const run=await ledger.createRun({repository:repo.slug,updates:[],class:'routine',passId,pilotId});
      let state=inventory.status;
      if(state==='ok') {
        try {await ledger.reserve(run.runId,8,12);events.push('engine '+repo.slug);await ledger.updateRun(run.runId,{costUsd:6});state='candidate-ready';}
        catch {state='blocked(budget)';}
      }
      return {runs:[await ledger.updateRun(run.runId,{state})],skipped:[],queued:[]};
    },
    notify:async()=>{events.push('notify');return {ok:true};}
  };
  return {stateDir,ledger,now,config,dependencies,events};
}

test('one pass tracks first, continues on a blocked inventory, respects spend and persists one notification',async t=>{
  const f=await fixture(t);
  const pass=await runAll(f);
  assert.deepEqual(f.events,['track','engine example/one','notify']);
  assert.deepEqual(pass.repositories.map(r=>r.status),['candidate-ready','blocked(inventory)','blocked(budget)']);
  const saved=JSON.parse(await readFile(join(f.stateDir,'passes',pass.passId+'.json'),'utf8'));
  assert.equal(saved.finishedAt,f.now().toISOString());
  assert.equal(saved.repositories.length,3);
  assert.equal(saved.notification.ok,true);
});

test('pilot allowance counts unknown reservations and stops starts at its end date',async()=>{
  const window={pilotId:'p',startAt:'2026-12-01T00:00:00Z',endAt:'2026-12-22T00:00:00Z',thresholds:{totalUsd:150}};
  const ledger={listRuns:async()=>[{pilotId:'p',reservation:{capUsd:15},costUsd:null},{pilotId:'p',reservation:{capUsd:5},costUsd:6},{pilotId:'different',costUsd:9}]};
  assert.equal(await pilotBudgetRemaining(window,ledger,new Date('2026-12-11')),129);
  assert.equal(await pilotBudgetRemaining(window,ledger,new Date('2026-12-22')),0);
});

test('a halted pass starts no repository work and preserves the halt in its summary',async t=>{
  const f=await fixture(t);
  const run=await f.ledger.createRun({repository:'example/one',updates:[]});
  await f.ledger.halt(run.runId,'remote mismatch');
  const pass=await runAll(f);
  assert.equal(pass.state,'halted');
  assert.deepEqual(f.events,['notify']);
  assert.equal(pass.repositories.length,3);
});

test('the runbook covers ledger states and emitted blocked and failed reasons',async()=>{
  const text=await readFile(new URL('../docs/deps-triage.md',import.meta.url),'utf8');
  const states=new Set(['planned','worktree-created','engine-running','verifying','candidate-ready','no-change','declined','interrupted','needs-owner']);
  for (const name of ['ledger','run','pass','engine','config','inventory','verify','track']) {
    const source=await readFile(new URL('./deps-triage-'+name+'.mjs',import.meta.url),'utf8');
    for (const [state] of source.matchAll(/(?:blocked|failed|held)\([a-z-]+\)/g)) states.add(state);
  }
  for(const state of states) assert.ok(text.includes('`'+state+'`'),state);
});

test('a stale candidate or retained cleanup makes its repository visible in pass attention',async t=>{
  const f=await fixture(t);
  f.config.repositories=f.config.repositories.slice(0,1);
  f.dependencies.track=async()=>[{repository:'example/one',state:'stale',runId:'prior'}];
  f.dependencies.run=async()=>({runs:[{runId:'new',state:'no-change'}],skipped:[],queued:[]});
  const pass=await runAll(f);
  assert.equal(pass.state,'attention');
  assert.equal(pass.repositories[0].tracking[0].runId,'prior');
});

test('a late repository failure retains earlier run IDs and candidate counts',async t=>{
  const f=await fixture(t); f.config.repositories=f.config.repositories.slice(0,1);
  f.dependencies.run=async ({repo,passId})=>{
    const run=await f.ledger.createRun({repository:repo.slug,passId,updates:[]});
    await f.ledger.updateRun(run.runId,{state:'candidate-ready'});
    throw Error('later batch interrupted');
  };
  const pass=await runAll(f);
  assert.equal(pass.repositories[0].status,'failed(incomplete)');
  assert.equal(pass.repositories[0].candidates.length,1);
  assert.deepEqual(pass.repositories[0].runIds,pass.repositories[0].candidates);
});

test('a recovered pass records the candidate and unvisited repositories without repeating work',async t=>{
  const f=await fixture(t);
  const {mkdir,writeFile}=await import('node:fs/promises');
  const {randomUUID}=await import('node:crypto');
  const id=randomUUID(),scope=f.config.repositories.map(r=>r.slug);
  const path=join(f.stateDir,'passes',id+'.json');
  await mkdir(join(f.stateDir,'passes'),{mode:0o700});
  await writeFile(path,JSON.stringify({passId:id,state:'running',startedAt:f.now().toISOString(),scope,repositories:[{repository:scope[0],inventory:{updates:[]}}]}),{mode:0o600});
  const run=await f.ledger.createRun({repository:scope[0],passId:id,updates:[]});
  await f.ledger.updateRun(run.runId,{state:'candidate-ready'});
  await runAll(f);
  const saved=JSON.parse(await readFile(path));
  assert.equal(saved.state,'interrupted');
  assert.deepEqual(saved.repositories[0].candidates,[run.runId]);
  assert.equal(saved.repositories[1].status,'unvisited');
  assert.ok(saved.recoveredAt);
  assert.equal(f.events.filter(item=>item==='notify').length,1);
});

test('exhausting pilot spend still records inventories within the open window',async t=>{
  const f=await fixture(t);
  const pilot={pilotId:'p',startAt:'2026-12-01',endAt:'2026-12-22',thresholds:{totalUsd:0},budgets:f.config.budgets,repositories:['example/one']};
  f.dependencies.run=async ({remainingBudget})=>{
    assert.equal(await remainingBudget(),0);
    return {runs:[{runId:'budget',state:'blocked(budget)'}],skipped:[],queued:[]};
  };
  const pass=await runAll({...f,pilot});
  assert.equal(pass.repositories[0].inventory.repository,'example/one');
  assert.equal(pass.repositories[0].status,'blocked(budget)');
});
