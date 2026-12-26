import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLedger } from './deps-triage-ledger.mjs';

const repository = 'example/project';
const key = 'npm:lib@1.2.3';
const day = '2026-12-11';
const now = () => new Date(day + 'T09:10:00.000Z');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'sutura-deps-ledger-'));
  const stateDir = join(root, 'state');
  const ledger = createLedger(stateDir, { now });
  const release = await ledger.lock();
  t.after(async () => {
    try { await release(); } finally { await rm(root, { recursive: true, force: true }); }
  });
  const create = (slug = repository) => ledger.createRun({ repository: slug, updates: [{ key }] });
  return { root, stateDir, ledger, create };
}

test('the lock names its live owner, and recovers a dead local owner', { timeout: 30000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'sutura-deps-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const ledger = createLedger(root, { now });
  const deadPid = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  const path = join(root, 'run.lock');
  await writeFile(path, JSON.stringify({ hostname: hostname(), pid: deadPid, token: 'dead-owner' }), { mode: 0o600 });
  const release = await ledger.lock();
  try {
    assert.equal((await ledger.status()).lock.pid, process.pid);
    await assert.rejects(createLedger(root).lock(), error => error.message.includes(path) && error.message.includes(String(process.pid)));
  } finally { await release(); }
  assert.equal((await ledger.status()).lock, null);
});

test('same-clock runs have distinct private records and ids cannot escape the run directory', async t => {
  const { root, ledger, create } = await fixture(t);
  const one = await create();
  const two = await create();
  assert.notEqual(one.runId, two.runId);
  assert.equal(one.state, 'planned');
  assert.equal(one.createdAt, now().toISOString());
  assert.equal((await stat(ledger.runDir(one.runId))).mode & 0o777, 0o700);
  assert.equal((await stat(join(ledger.runDir(one.runId), 'run.json'))).mode & 0o777, 0o600);
  await assert.rejects(ledger.getRun('../elsewhere'), /run ID/iu);
  await mkdir(join(root, 'other'));
  const empty = await create();
  await rm(ledger.runDir(empty.runId), { recursive: true });
  await symlink(join(root, 'other'), ledger.runDir(empty.runId));
  await assert.rejects(ledger.getRun(empty.runId), /directory/iu);
});

test('failed attempts and dropped updates are counted once per repository, version, and run', async t => {
  const { ledger, create, stateDir } = await fixture(t);
  const first = await create();
  const second = await create();
  const patch = { state: 'failed(budget)' };
  await ledger.updateRun(first.runId, patch);
  await ledger.updateRun(first.runId, patch);
  await ledger.updateRun(second.runId, { state: 'candidate-ready', outcomes: [{ key, outcome: 'dropped', reason: 'compile error' }] });
  const update = (await ledger.readUpdates(repository))[key];
  assert.equal(update.failedAttempts, 2);
  assert.equal(update.needsOwner, true);
  assert.deepEqual(update.reasons, ['failed(budget)', 'compile error']);
  assert.equal((await ledger.readUpdates(repository))['npm:lib@1.2.4'], undefined);
  const other = await create('example/second');
  await ledger.updateRun(other.runId, patch);
  assert.equal((await ledger.readUpdates('example/second'))[key].failedAttempts, 1);
  assert.equal(await ledger.retry(repository, key), true);
  await ledger.recover();
  assert.equal((await ledger.readUpdates(repository))[key]?.needsOwner ?? false, false);
  assert.equal((await ledger.readUpdates('example/second'))[key].failedAttempts, 1);
  assert.equal((await stat(join(stateDir, 'updates.json'))).mode & 0o777, 0o600);
});

test('interruption between terminal record and update accounting is recovered exactly once', async t => {
  const { ledger, create, stateDir } = await fixture(t);
  const run = await create();
  await ledger.updateRun(run.runId, { state: 'failed(gates)' });
  await rm(join(stateDir, 'updates.json'));
  await ledger.recover();
  await ledger.recover();
  assert.equal((await ledger.readUpdates(repository))[key].failedAttempts, 1);
});

test('reservations cap all repositories and survive unmeasured interruption', { timeout: 30000 }, async t => {
  const { ledger, create } = await fixture(t);
  const run = await create();
  await ledger.reserve(run.runId, 5, 6);
  assert.equal(await ledger.dailySpend(), 5);
  const another = await create('example/second');
  await assert.rejects(ledger.reserve(another.runId, 2, 6), /budget/iu);
  const deadPid = Number(execFileSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }));
  await ledger.updateRun(run.runId, { state: 'engine-running', enginePid: deadPid, worktree: '/fixture/kept' });
  assert.equal((await ledger.status()).runs.find(r => r.runId === run.runId).state, 'interrupted');
  await ledger.recover();
  const interrupted = await ledger.getRun(run.runId);
  assert.equal(interrupted.state, 'interrupted');
  assert.equal(interrupted.worktree, '/fixture/kept');
  assert.equal(await ledger.dailySpend(), 5);
  assert.equal(await ledger.dailySpend('2026-12-12'), 0);
});

test('settled reservations use actual cost including zero without allowing invalid costs', async t => {
  const { ledger, create } = await fixture(t);
  const first = await create();
  await ledger.reserve(first.runId, 5, 5);
  await assert.rejects(ledger.updateRun(first.runId, { costUsd: -2 }), /cost/iu);
  await ledger.updateRun(first.runId, { costUsd: 0.25, state: 'failed(gates)' });
  assert.equal(await ledger.dailySpend(), 0.25);
  const second = await create();
  await ledger.reserve(second.runId, 4.75, 5);
  await ledger.updateRun(second.runId, { costUsd: 0, state: 'blocked(engine-auth)' });
  assert.equal(await ledger.dailySpend(), 0.25);
});

test('recovery retains a surviving engine and does not start competing work', async t => {
  const { ledger, create } = await fixture(t);
  const run = await create();
  await ledger.updateRun(run.runId, { state: 'engine-running', enginePid: process.pid });
  await assert.rejects(ledger.recover(), error => error.message.includes(run.runId) && error.message.includes(String(process.pid)));
  assert.equal((await ledger.getRun(run.runId)).state, 'engine-running');
});

test('halt survives restart and resume records the owner, time, reason, and original halt', async t => {
  const { ledger, create, stateDir } = await fixture(t);
  const run = await create();
  await ledger.halt(run.runId, 'unexpected remote ref');
  await assert.rejects(createLedger(stateDir).assertRunnable(), err =>
    err.message.includes('deps:triage resume') && err.message.includes(run.runId) && err.message.includes('unexpected remote ref'));
  const receipt = await ledger.resume('remote inspected');
  assert.equal(receipt.reason, 'remote inspected');
  assert.equal(receipt.halt.runId, run.runId);
  assert.equal(receipt.resumedAt, now().toISOString());
  assert.ok(receipt.resumedBy);
  await ledger.assertRunnable();
  assert.equal(JSON.parse(await readFile(join(ledger.runDir(run.runId), 'resume.json'), 'utf8')).reason, 'remote inspected');
});

test('interrupted initial record writes do not hide completed runs or their reservations', async t => {
  const { ledger, stateDir, create } = await fixture(t);
  const run = await create();
  await ledger.reserve(run.runId, 5, 6);
  const pending = join(stateDir, 'runs', '.' + run.runId + '.creating');
  await mkdir(pending, { mode: 0o700 });
  const result = await ledger.status();
  assert.equal(result.runs.length, 1);
  assert.deepEqual(result.unfinishedInitializations, [pending]);
  assert.equal(await ledger.dailySpend(), 5);
});

test('reservations replace preliminary cost estimates and dropped-only runs count attempts', async t => {
  const { ledger } = await fixture(t);
  const run = await ledger.createRun({ repository, updates: [key], costUsd: 0 });
  await ledger.reserve(run.runId, 5, 6);
  assert.equal(await ledger.dailySpend(), 5);
  await ledger.updateRun(run.runId, { state: 'no-change', outcomes: [{ key, outcome: 'dropped', reason: 'unsatisfiable peer' }] });
  assert.equal((await ledger.readUpdates(repository))[key].failedAttempts, 1);
});

test('recovery records dead runs even when another engine is still alive', {timeout:30000}, async t => {
  const {ledger,create} = await fixture(t);
  await create(); await create();
  const [live,dead] = await ledger.listRuns();
  const departed = Number(execFileSync(process.execPath,['-p','process.pid'],{encoding:'utf8'}));
  await ledger.updateRun(live.runId,{state:'engine-running',enginePid:process.pid});
  await ledger.updateRun(dead.runId,{state:'engine-running',enginePid:departed});
  await assert.rejects(ledger.recover(), /alive/);
  assert.equal((await ledger.getRun(dead.runId)).state,'interrupted');
  assert.equal((await ledger.getRun(live.runId)).state,'engine-running');
});

test('the first terminal record freezes its completion timestamp',async t=>{
  const {ledger,create}=await fixture(t);
  const run=await create();
  const saved=await ledger.updateRun(run.runId,{state:'no-change'});
  assert.equal(saved.completedAt,now().toISOString());
  await assert.rejects(ledger.updateRun(run.runId,{completedAt:'2026-12-10'}),/immutable/);
  assert.equal((await ledger.updateRun(run.runId,{cleanup:{status:'retained'}})).completedAt,saved.completedAt);
});

test('infrastructure failures preserve attributed attempts and the existing owner block', async t => {
  const { ledger, create } = await fixture(t);
  const fail = async (reason,chargeable) => {
    const run = await create();
    return ledger.updateRun(run.runId, { state:'failed(incomplete)',reason,...(chargeable === undefined ? {} : {attemptChargeable:chargeable}) });
  };
  await fail('Docker unavailable', false);
  await fail('base install failed', false);
  assert.equal((await ledger.readUpdates(repository))[key],undefined);
  await fail('legacy attempt',undefined);
  await fail('engine candidate invalid',true);
  await fail('verification worker unavailable', false);
  const entry = (await ledger.readUpdates(repository))[key];
  assert.deepEqual(entry.reasons,['legacy attempt','engine candidate invalid']);
  assert.equal(entry.needsOwner,true);
});

test('two policy holds exhaust the allowance for each attempted version', async t => {
  const { ledger, create } = await fixture(t);
  for (let i=0;i<2;i++) {
    const run = await create();
    await ledger.updateRun(run.runId,{state:'held(policy)',attemptChargeable:true,reason:'mechanical check failed'});
  }
  await ledger.recover();
  const entry = (await ledger.readUpdates(repository))[key];
  assert.equal(entry.failedAttempts,2); assert.equal(entry.needsOwner,true);
});

test('stray files cannot disrupt run discovery or hide malformed run receipts', async t => {
  const { ledger, stateDir, create } = await fixture(t);
  const run = await create(), directory = join(stateDir,'runs');
  await ledger.reserve(run.runId,4,10);
  for (const name of ['.DS_Store','notes.txt']) await writeFile(join(directory,name),'unrelated');
  await symlink('/missing',join(directory,'unrelated-link'));
  assert.deepEqual((await ledger.listRuns()).map(r=>r.runId),[run.runId]);
  assert.equal(await ledger.dailySpend(),4);
  const bad = await create();
  await rm(join(ledger.runDir(bad.runId),'run.json'));
  await assert.rejects(ledger.listRuns(),/private regular file/);
});

test('planning state retains waiting candidates across restarts without overriding owner blocks', async t => {
  const { ledger,stateDir } = await fixture(t);
  const other = 'npm:lib@1.2.4';
  const run = await ledger.createRun({repository,updates:[key,other]});
  await ledger.updateRun(run.runId,{state:'candidate-ready',outcomes:[{key,outcome:'applied'},{key:other,outcome:'dropped',reason:'failed build'}]});
  for (const state of ['candidate-ready','stale','blocked(tracking)','awaiting-push']) {
    await ledger.updateRun(run.runId,{tracking:{state}});
    const fresh = createLedger(stateDir);
    const index = await fresh.readUpdates(repository);
    assert.equal(index[key].pendingCandidate,run.runId);
    assert.equal(index[other].pendingCandidate,undefined);
    assert.equal((await fresh.readUpdates('example/other'))[key],undefined);
  }
  await ledger.updateRun(run.runId,{cleanup:{status:'retained'}});
  assert.equal((await ledger.readUpdates(repository))[key].pendingCandidate,run.runId);
  await ledger.updateRun(run.runId,{cleanup:{status:'removed'}});
  assert.equal((await ledger.readUpdates(repository))[key]?.pendingCandidate,undefined);
});

test('the last active receipt wins without persisting derived holds or losing mixed outcomes', async t => {
  const { ledger, stateDir } = await fixture(t);
  const dropped = 'npm:other@1.2.3';
  for (let i = 0; i < 2; i++) await ledger.createRun({ repository, updates: [key, dropped] });
  const [legacy, tracked] = await ledger.listRuns();
  for (const run of [legacy, tracked]) {
    await ledger.updateRun(run.runId, {
      state: 'candidate-ready',
      ...(run === legacy ? {} : { tracking: { state: 'blocked(tracking)' } }),
      outcomes: [
        { key, outcome: run === legacy ? 'applied' : 'applied-with-fix' },
        { key: dropped, outcome: 'dropped', reason: run.runId },
      ],
    });
  }
  const path = join(stateDir, 'updates.json');
  const original = await readFile(path);
  const check = async expected => {
    const updates = await ledger.readUpdates(repository);
    assert.deepEqual(updates[key], expected && { pendingCandidate: expected });
    assert.deepEqual(updates[dropped], {
      declined: false, failedAttempts: 2, needsOwner: true, reasons: [legacy.runId, tracked.runId],
    });
    assert.deepEqual(await readFile(path), original);
  };
  await check(tracked.runId);
  for (const state of ['integrated-unchanged', 'integrated-modified', 'superseded']) {
    await ledger.updateRun(tracked.runId, { tracking: { state } });
    await check(legacy.runId);
  }
  await ledger.updateRun(legacy.runId, { cleanup: { status: 'removed' } });
  await check(undefined);
});

test('the normal repository runner reports a waiting candidate without starting another attempt', async t => {
  const { ledger, root } = await fixture(t);
  const { runRepository } = await import('./deps-triage-run.mjs');
  const update = {key,name:'lib',version:'1.2.3',class:'routine',ecosystem:'npm',pullRequests:[2]};
  const first = await ledger.createRun({repository,updates:[update]});
  await ledger.updateRun(first.runId,{state:'candidate-ready',outcomes:[{key,outcome:'applied'}]});
  const result = await runRepository({repo:{slug:repository,checkout:join(root,'unused')},ledger,
    config:{maxMajorsPerRun:1,budgets:{majorUsd:15,routineUsd:5,dailyUsd:30}},
    inventory:{repository,observedAt:now().toISOString(),status:'ok',updates:[update],pullRequests:[{number:2}]}
  });
  assert.equal(result.runs[0].state,'no-change');
  assert.equal(result.runs[0].reservation,undefined);
  assert.deepEqual(result.skipped,[{key,reason:'pending-candidate'}]);
  assert.equal(await ledger.dailySpend(),0);
});

test('two consecutive reserved infrastructure failures hold only their exact repository and version', async t => {
  const { ledger, stateDir } = await fixture(t);
  const nextVersion = 'npm:lib@1.2.4';
  async function attempt(slug, keys, result, reserve = true, runClass = 'routine') {
    const run = await ledger.createRun({repository:slug,updates:keys,class:runClass});
    if (reserve) await ledger.reserve(run.runId,5,50);
    await ledger.updateRun(run.runId,result);
    return run;
  }
  const infra = reason => ({state:'failed(gates)',reason,attemptChargeable:false});
  await attempt(repository,[key],{state:'failed(gates)',reason:'invalid candidate',attemptChargeable:true});
  await attempt(repository,[key,nextVersion],infra('gate timeout'));
  await attempt(repository,[key],infra('daemon offline'),false);
  await attempt(repository,[key],infra('base control failure'),false,'base-control');
  await attempt('example/second',[key],infra('provider unavailable'));
  const last = await attempt(repository,[key],infra('worker stopped'));
  await ledger.updateRun(last.runId,{notes:'same receipt'});
  await ledger.recover();
  const updates = await createLedger(stateDir).readUpdates(repository);
  assert.equal(updates[key].infrastructureHold,true);
  assert.deepEqual(updates[key].infrastructureReasons,['gate timeout','worker stopped']);
  assert.equal(updates[key].failedAttempts,1);
  assert.deepEqual(updates[key].reasons,['invalid candidate']);
  assert.equal(updates[key].needsOwner,false);
  assert.notEqual(updates[nextVersion].infrastructureHold,true);
  assert.notEqual((await ledger.readUpdates('example/second'))[key].infrastructureHold,true);
  assert.equal(await ledger.retry(repository,key),true);
  await ledger.recover();
  const cleared = (await ledger.readUpdates(repository))[key];
  assert.notEqual(cleared?.infrastructureHold,true);
  assert.equal(cleared.failedAttempts,1);
});

test('a reserved successful run breaks an infrastructure streak; an interrupted reservation starts a new one', async t => {
  const { ledger,create } = await fixture(t);
  async function settle(state,reason) {
    const run = await create();
    await ledger.reserve(run.runId,1,6);
    await ledger.updateRun(run.runId,{state,reason,attemptChargeable:false});
  }
  await settle('failed(incomplete)','worker timeout');
  await settle('no-change','success');
  await settle('interrupted','lost controller');
  let update = (await ledger.readUpdates(repository))[key];
  assert.deepEqual(update.infrastructureReasons,['lost controller']);
  assert.notEqual(update.infrastructureHold,true);
  await settle('blocked(engine-auth)','authentication failed');
  update = (await ledger.readUpdates(repository))[key];
  assert.equal(update.infrastructureHold,true);
  assert.deepEqual(update.infrastructureReasons,['lost controller','authentication failed']);
  assert.equal(update.failedAttempts,0);
});
