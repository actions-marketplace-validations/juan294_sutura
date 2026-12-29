import assert from 'node:assert/strict';
import test from 'node:test';
import { planRun } from './deps-triage-plan.mjs';

const config = { maxMajorsPerRun: 1, budgets: { majorUsd: 15 } };
const update = (key, kind, ...pullRequests) => ({ key, class: kind, pullRequests, cooling: false });
const inventory = {
  status: 'ok',
  pullRequests: [
    { number: 31, createdAt: '2026-12-03T19:00:00Z' },
    { number: 20, createdAt: '2026-12-01T22:30:00+02:00' },
    { number: 18, createdAt: '2026-12-01T21:00:00Z' },
  ],
  updates: [
    update('npm:b@5', 'major', 18),
    update('npm:x@1.2', 'routine', 31),
    update('npm:a@4', 'major', 31, 20),
    update('npm:y@1.1', 'routine', 31),
  ],
};
const keys = rows => rows.map(row => row.key);

test('splits a grouped pull request and selects the major with the oldest associated PR', () => {
  const snapshot = structuredClone(inventory);
  const planned = planRun(inventory, {}, config);
  assert.deepEqual(keys(planned.routine), ['npm:x@1.2', 'npm:y@1.1']);
  assert.deepEqual(keys(planned.majors), ['npm:a@4']);
  assert.deepEqual(keys(planned.queued), ['npm:b@5']);
  assert.deepEqual(planned.skipped, []);
  assert.deepEqual(inventory, snapshot);
});

test('flags cooldown, unknown class, attempt limit and decline at the exact version', () => {
  const input = {
    ...inventory,
    updates: [
      { ...update('npm:cool@4', 'major', 31), cooling: true },
      update('unclassified:pr-45', 'unclassified', 31),
      update('npm:failed@3', 'routine', 18),
      update('npm:hold@4', 'major', 20),
      update('npm:hold@5', 'major', 31),
    ],
  };
  const state = { 'npm:failed@3': { failedAttempts: 2 }, 'npm:hold@4': { declined: true, citedPath: 'docs/decisions/pin.md' } };
  const planned = planRun(input, state, config);
  assert.deepEqual(keys(planned.majors), ['npm:hold@5']);
  assert.deepEqual(planned.routine, []);
  assert.deepEqual(planned.skipped, [
    { key: 'npm:cool@4', reason: 'cooling' },
    { key: 'unclassified:pr-45', reason: 'unclassified' },
    { key: 'npm:failed@3', reason: 'needs-owner' },
    { key: 'npm:hold@4', reason: 'declined' },
  ]);
});

test('deduplicates keys, preserves PR references, and holds conflicting classifications or a cooling duplicate', () => {
  const input = {
    ...inventory,
    updates: [
      update('npm:first@3', 'major', 31),
      update('npm:first@3', 'major', 20),
      update('npm:other@2', 'major', 18),
      update('npm:test@4', 'routine', 31),
      update('npm:test@4', 'major', 18),
      update('npm:cool@2', 'routine', 18),
      { ...update('npm:cool@2', 'routine', 31), cooling: true },
    ],
  };
  const snapshot = structuredClone(input);
  const planned = planRun(input, {}, config);
  assert.deepEqual(keys(planned.majors), ['npm:first@3']);
  assert.deepEqual(planned.majors[0].pullRequests, [31, 20]);
  assert.deepEqual(keys(planned.queued), ['npm:other@2']);
  assert.deepEqual(planned.skipped, [{ key: 'npm:test@4', reason: 'unclassified' }, { key: 'npm:cool@2', reason: 'cooling' }]);
  assert.deepEqual(input, snapshot);
});

test('class filters narrow the selection and a named update overrides only the count cap', () => {
  const one = planRun(inventory, {}, { ...config, maxMajorsPerRun: 0 }, { update: 'npm:b@5' });
  assert.deepEqual(keys(one.majors), ['npm:b@5']);
  assert.deepEqual(one.routine, []);
  assert.deepEqual(one.queued, []);
  assert.deepEqual(planRun(inventory, {}, config, { class: 'routine' }).majors, []);
  assert.deepEqual(planRun(inventory, {}, config, { class: 'major' }).routine, []);
  const held = planRun(inventory, { 'npm:b@5': { needsOwner: true } }, config, { update: 'npm:b@5' });
  assert.deepEqual(held.majors, []);
  assert.deepEqual(held.skipped, [{ key: 'npm:b@5', reason: 'needs-owner' }]);
  const missing = planRun(inventory, {}, config, { update: 'npm:missing@1' });
  assert.deepEqual(missing.skipped, [{ key: 'npm:missing@1', reason: 'not-found' }]);
});

test('a budget below one major cap blocks even a named update; an exact balance permits it', () => {
  const key = 'npm:a@4';
  const low = planRun(inventory, {}, config, { update: key, remainingUsd: 14.99 });
  assert.deepEqual(low.majors, []);
  assert.deepEqual(low.skipped, [{ key, reason: 'budget' }]);
  const full = planRun(inventory, {}, config, { update: key, remainingUsd: 15 });
  assert.deepEqual(keys(full.majors), [key]);
});

test('incomplete inventory cannot schedule updates; invalid filters or a nonnumeric budget fail closed', () => {
  const blocked = planRun({ ...inventory, status: 'blocked(inventory)' }, {}, config);
  assert.deepEqual(blocked.majors, []);
  assert.deepEqual(blocked.routine, []);
  assert.throws(() => planRun(inventory, {}, config, { class: 'other' }), /class/u);
  assert.throws(() => planRun(inventory, {}, config, { remainingUsd: NaN }), /remainingUsd/u);
});

test('blocked checkout without inventory lists stays empty, including an explicit update request', () => {
  const blocked = { repository: 'example/project', status: 'blocked(checkout)', reason: 'Missing checkout' };
  const expected = { routine: [], majors: [], queued: [], skipped: [] };
  assert.deepEqual(planRun(blocked, {}, config), expected);
  assert.deepEqual(planRun(blocked, {}, config, { update: 'npm:a@4' }), {
    ...expected, skipped: [{ key: 'npm:a@4', reason: 'blocked(checkout)' }],
  });
});

test('missing PR creation times leave routine eligibility intact and order tied majors by key', () => {
  const missingDates = { ...inventory, pullRequests: [{ number: 31 }] };
  const selected = planRun(missingDates, {}, config);
  assert.deepEqual(keys(selected.routine), ['npm:x@1.2', 'npm:y@1.1']);
  assert.deepEqual(keys(selected.majors), ['npm:a@4']);
  assert.deepEqual(keys(selected.queued), ['npm:b@5']);
});

test('persistent owner dispositions remain visible during a later cooldown', () => {
  const update = {key:'npm:lib@3',class:'major',cooling:true};
  const source = {status:'ok',updates:[update],pullRequests:[]};
  for (const [state,reason] of [[{declined:true},'declined'],[{needsOwner:true},'needs-owner']]) {
    assert.equal(planRun(source,{[update.key]:state},config).skipped[0].reason,reason);
  }
});

test('a waiting candidate blocks only its exact update even when explicitly selected', () => {
  const state = {'npm:a@4':{pendingCandidate:'waiting'},'npm:x@1.2':{pendingCandidate:'waiting'}};
  const planned = planRun(inventory,state,config);
  assert.deepEqual(keys(planned.routine),['npm:y@1.1']);
  assert.deepEqual(keys(planned.majors),['npm:b@5']);
  assert.deepEqual(planned.skipped,[{key:'npm:x@1.2',reason:'pending-candidate'},{key:'npm:a@4',reason:'pending-candidate'}]);
  assert.deepEqual(planRun(inventory,state,config,{update:'npm:a@4'}).majors,[]);
});

test('infrastructure holds block scheduled and explicit retries without hiding a historical needs-owner block', () => {
  const key = 'npm:a@4';
  const state = {[key]:{infrastructureHold:true,infrastructureReasons:['first timeout','second timeout'],failedAttempts:0}};
  for (const options of [{},{update:key}]) {
    const result = planRun(inventory,state,config,options);
    assert.deepEqual(result.skipped.find(row=> row.key===key),{key,reason:'infrastructure-hold'});
    assert.ok(!result.majors.some(row=>row.key===key));
  }
  state[key].needsOwner = true;
  assert.equal(planRun(inventory,state,config,{update:key}).skipped[0].reason,'needs-owner');
});
