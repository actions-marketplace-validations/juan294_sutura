import { prepareQualityExperiment, scoreQualityOutputs, freezeQualitySelection, executeQualityStep, main } from './datalab-quality-experiment.mjs';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import * as core from '../packages/evaluation/dist/index.js';
import { contentHash } from './evidence-contract.mjs';

function source(split = 'validation') {
  const executed = { recordId: 'case-a', failureExcerpt: 'expected 3 received 2', candidateDiff: '-floor\n+ceil', publicContracts: [], observations: [{ command: 'test', exitCode: 0, output: 'passed' }], changedPaths: ['page.js'] };
  const entries = [{ customId: 'case-a', record: core.blindExecutedRecord(executed), split, rootFamily: 'pagination', provenance: { source: 'local fixture', license: 'MIT', revision: 'v1' }, scoringKey: { truth: 'preserves-contract', oracleRevision: 'private-oracle-v1' } }];
  const manifest = { schemaVersion: 'sutura-verified-program-manifest-v1', identity: { candidateCommit: 'a'.repeat(40), imageDigest: 'b'.repeat(64), corpusHash: 'c'.repeat(64), splitHash: 'd'.repeat(64), configHash: 'e'.repeat(64) }, models: [{ modelId: 'verified-model', inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.2, priceAsOf: '2026-09-08' }], caps: { subjects: 1, repetitions: 1, modelTurnsPerSubject: 2, maxOutputTokens: 512, sandboxOperations: 1, elapsedTimeSec: 43200, inferenceUsd: 1, rawSandboxUnits: 1, concurrency: 1 }, mode: 'live', subjects: ['case-a'], stopPolicy: 'One batch; no relaunch. Retain terminal errors.' };
  if (split === 'held-out') { entries[0].rootFamily = 'held-family'; entries[0].customId = 'case-held'; manifest.subjects = ['case-held']; }
  return { entries, sources: { [entries[0].customId]: JSON.stringify(executed) }, manifest, split };
}
function output(request, overrides = {}) {
  return { customId: request.customId, response: { body: { model: 'verified-model', choices: [{ message: { content: JSON.stringify({ label: 'preserves-contract', confidence: 0.9, citedEvidence: [] }) } }], usage: { prompt_tokens: 100, completion_tokens: 20 } } }, ...overrides };
}

test('v2 prepare binds private sources and caps while only uploading blinded prompt rows', () => {
  const prepared = prepareQualityExperiment(source(), core);
  assert.equal(prepared.request.upload.rows.length, 2);
  assert.doesNotMatch(JSON.stringify(prepared.request.upload), /private-oracle|scoringKey|rootFamily|preserves-contract.*oracle/u);
  assert.equal(prepared.request.sidecarHash, contentHash(prepared.sidecar));
  assert.ok(prepared.request.maximumCostUsd <= 1);
  const changed = source(); changed.sources['case-a'] += ' ';
  assert.throws(() => prepareQualityExperiment(changed, core), /source/u);
  const altered = source(); altered.entries[0].record.candidateDiff = 'tampered';
  assert.throws(() => prepareQualityExperiment(altered, core), /source|blinded/u);
  const over = source(); over.manifest.caps.inferenceUsd = 0.000001;
  assert.throws(() => prepareQualityExperiment(over, core), /cap/u);
});

test('heldout requires validation-selected frozen prompt and prepares exactly one arm', () => {
  assert.throws(() => prepareQualityExperiment(source('held-out'), core), /selection/u);
  const validation = prepareQualityExperiment(source(), core);
  const report = scoreQualityOutputs(validation.request.upload.rows.map((row) => output(row)), validation.request, validation.sidecar, core);
  const terminal = { ...report, terminalStatus: 'succeeded' };
  delete terminal.reportHash; terminal.reportHash = contentHash(terminal);
  const selection = freezeQualitySelection(terminal, validation.request);
  const held = prepareQualityExperiment({ ...source('held-out'), selection }, core);
  assert.equal(held.request.upload.rows.length, 1);
  assert.equal(held.request.variants[0], selection.variant);
  assert.throws(() => freezeQualitySelection(report, { ...validation.request, split: 'development' }), /validation/u);
  const changed = source('held-out'); changed.manifest.identity.configHash = 'f'.repeat(64);
  assert.throws(() => prepareQualityExperiment({ ...changed, selection }, core), /identity/u);
});

test('partial outputs preserve missing/error costs and prevent selection', () => {
  const { request, sidecar } = prepareQualityExperiment(source(), core);
  const report = scoreQualityOutputs([output(request.upload.rows[0])], request, sidecar, core);
  assert.equal(report.missingOutputs, 1);
  assert.equal(report.unknownCost, 1);
  assert.equal(report.totalCostUsd, null);
  assert.throws(() => freezeQualitySelection(report, request), /complete/u);
  const failed = output(request.upload.rows[0], { error: { message: 'failed' } });
  const failureReport = scoreQualityOutputs([failed], request, sidecar, core);
  assert.equal(failureReport.errors.length, 1);
  assert.ok(failureReport.knownCostUsd > 0);
  assert.equal(failureReport.scores[request.variants[0]].scored, 0);
});

test('scoring rejects changed private keys, unknown/duplicate IDs and model drift', () => {
  const { request, sidecar } = prepareQualityExperiment(source(), core);
  const row = output(request.upload.rows[0]);
  assert.throws(() => scoreQualityOutputs([row, row], request, sidecar, core), /duplicate/u);
  assert.throws(() => scoreQualityOutputs([{ ...row, customId: 'other' }], request, sidecar, core), /unknown/u);
  const changed = structuredClone(sidecar); changed.entries[0].scoringKey.truth = 'breaks-contract';
  assert.throws(() => scoreQualityOutputs([row], request, changed, core), /sidecar/u);
  row.response.body.model = 'other-model';
  const report = scoreQualityOutputs([row], request, sidecar, core);
  assert.equal(report.errors[0].reason, 'model-mismatch');
  assert.equal(report.unknownCost, 2);
  assert.equal(report.knownCostUsd, 0);
  delete row.response.body.model;
  const missingIdentity = scoreQualityOutputs([row], request, sidecar, core);
  assert.equal(missingIdentity.errors[0].reason, 'missing-model-identity');
  assert.equal(missingIdentity.unknownCost, 2);
  assert.equal(report.scores[request.variants[0]].scored, 0);
});

async function uploadedExperiment(t) {
  const root = await mkdtemp(join(tmpdir(), 'sutura-quality-batch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'experiment');
  const dispatchRegistryDirectory = join(root, 'registry');
  const prepared = prepareQualityExperiment(source(), core);
  const { requestHash, upload, manifest: { manifestHash } } = prepared.request;
  const now = () => '2026-09-08T00:00:00.000Z';
  const created = Date.parse(now()) / 1000;
  const operation = {
    id: 'job-1', type: 'batch_inference', status: 'succeeded', created_at: created, finished_at: created,
    src: [{ id: 'data', version: 'v1' }], dst: [{ id: 'out', version: 'v2' }],
    params: { model: 'verified-model', completion_window: '12h' },
  };
  const provider = {
    calls: [],
    content: () => upload.rows,
    submit: () => operation,
    lookup: () => operation,
  };
  const client = new core.DataLabClient({
    apiKey: 'fixture-only',
    fetch: async (url, init) => {
      const call = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
      provider.calls.push(call);
      switch (call) {
        case 'POST /v1/datasets':
        case 'GET /v1/datasets/data':
          return Response.json({ id: 'data', name: upload.name, current_version: 'v1', status: 'READY' });
        case 'GET /v1/datasets/data/content':
          return Response.json({ version: 'v1', rows: await provider.content() });
        case 'POST /v1/operations':
          return Response.json(await provider.submit());
        case 'GET /v1/operations/wrong':
        case 'GET /v1/operations/job-1':
          return Response.json(await provider.lookup());
        case 'GET /v1/datasets/out':
          return Response.json({ id: 'out', name: 'result', current_version: 'v2', status: 'READY' });
        case 'GET /v1/datasets/out/content':
          return Response.json({ version: 'v2', rows: upload.rows.map((row) => output(row)) });
        default: assert.fail(`Unexpected request ${call}`);
      }
    },
  });
  const options = { core, client, dispatchRegistryDirectory, now };
  await executeQualityStep({ ...options, directory, step: 'prepare', prepared });
  await executeQualityStep({ ...options, directory, step: 'upload', authorization: 'DATA-LAB-UPLOAD-APPROVED', requestHash });
  assert.equal(provider.calls.filter((call) => call === 'GET /v1/datasets/data/content').length, 1);
  provider.calls.length = 0;
  const run = (step, extra = {}) => executeQualityStep({ ...options, directory, step, ...extra });
  return {
    directory, manifestHash, provider, operation, rows: upload.rows,
    intent: join(directory, 'batch-intent.json'),
    reservation: join(dispatchRegistryDirectory, `${manifestHash}.json`),
    record: { requestHash, directory, preparedAt: now() },
    state: () => readFile(join(directory, 'state.json'), 'utf8').then(JSON.parse),
    start: (extra) => run('run-batch', { requestHash, authorization: 'BATCH-INFERENCE-SPEND-APPROVED', ...extra }),
    recover: (operationId, from = directory) => main(['recover-batch', '--directory', from,
      ...(operationId === undefined ? [] : ['--operation-id', operationId])], options),
    finalize: () => run('finalize'),
    posts: () => provider.calls.filter((call) => call.startsWith('POST ')),
  };
}

test('a timeout on the second dataset read leaves no claims and permits an explicitly authorized restart', async (t) => {
  const batch = await uploadedExperiment(t);
  const uploaded = await batch.state();
  const { provider } = batch;
  provider.content = () => { throw new DOMException('dataset timeout', 'TimeoutError'); };
  const failure = await batch.start().catch((error) => error);
  assert.match(failure.message, /dataset timeout/u);
  assert.deepEqual(provider.calls, ['GET /v1/datasets/data', 'GET /v1/datasets/data/content']);
  assert.deepEqual(await batch.state(), uploaded);
  await assert.rejects(readFile(batch.reservation), { code: 'ENOENT' });
  await assert.rejects(readFile(batch.intent), { code: 'ENOENT' });
  assert.match(failure.message, /run-batch/u);
  provider.content = () => batch.rows;
  await assert.rejects(batch.start({ authorization: undefined }), /authorization/u);
  assert.equal(provider.calls.length, 2);
  assert.equal((await batch.start()).stage, 'dispatched');
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
  assert.deepEqual(JSON.parse(await readFile(batch.reservation)), batch.record);
  await assert.rejects(readFile(batch.intent), { code: 'ENOENT' });
  assert.equal((await batch.finalize()).terminalStatus, 'succeeded');
});

test('bad authorization stops before reads and a changed last row cannot consume the manifest', async (t) => {
  const batch = await uploadedExperiment(t);
  await assert.rejects(batch.start({ requestHash: 'other' }), /authorization/u);
  await assert.rejects(batch.start({ authorization: 'DATA-LAB-UPLOAD-APPROVED' }), /authorization/u);
  assert.deepEqual(batch.provider.calls, []);
  batch.provider.content = () => [batch.rows[0], { ...batch.rows[1], messages: [] }];
  await assert.rejects(batch.start(), /content changed/u);
  assert.deepEqual(batch.posts(), []);
  assert.equal((await batch.state()).stage, 'uploaded');
  await assert.rejects(readFile(batch.reservation), { code: 'ENOENT' });
  await assert.rejects(readFile(batch.intent), { code: 'ENOENT' });
});

test('two starts that both pass the dataset read compete for one exclusive manifest reservation', async (t) => {
  const batch = await uploadedExperiment(t);
  let arrivals = 0;
  let release;
  const bothReading = new Promise((resolve) => { release = resolve; });
  batch.provider.content = async () => {
    if (++arrivals === 2) release();
    await bothReading;
    return batch.rows;
  };
  const compete = () => batch.start().finally(release);
  const results = await Promise.allSettled([compete(), compete()]);
  assert.equal(arrivals, 2);
  assert.equal(results.filter(({ value }) => value?.stage === 'dispatched').length, 1);
  assert.match(results.find(({ status }) => status === 'rejected').reason.message, /recover-batch/u);
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
  assert.deepEqual(JSON.parse(await readFile(batch.reservation)), batch.record);
});

test('a concurrent reservation during a failing read suppresses retry advice', async (t) => {
  const batch = await uploadedExperiment(t);
  batch.provider.content = async () => {
    await mkdir(dirname(batch.reservation));
    await writeFile(batch.reservation, JSON.stringify(batch.record), { flag: 'wx' });
    throw new Error('dataset timeout');
  };
  await assert.rejects(batch.start(), (error) => {
    assert.doesNotMatch(error.message, /retry run-batch/u);
    return reconciliation(batch)(error);
  });
  assert.deepEqual(batch.posts(), []);
  assert.deepEqual(JSON.parse(await readFile(batch.reservation)), batch.record);
  await assert.rejects(readFile(batch.intent), { code: 'ENOENT' });
});

function reconciliation(batch) {
  return (error) => {
    assert.ok(error.message.includes(batch.manifestHash), error.message);
    assert.match(error.message, /provider history/iu);
    return true;
  };
}

test('a lost POST response preserves both claims and permits only matching GET recovery in the original directory', async (t) => {
  const batch = await uploadedExperiment(t);
  const { provider, operation } = batch;
  provider.submit = () => { throw new Error('response lost'); };
  const failure = await batch.start().catch((error) => error);
  assert.match(failure.message, /response lost/u);
  assert.deepEqual(JSON.parse(await readFile(batch.intent)), batch.record);
  assert.deepEqual(JSON.parse(await readFile(batch.reservation)), batch.record);
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
  reconciliation(batch)(failure);
  assert.match(failure.message, /recover-batch.*--operation-id/u);
  const before = provider.calls.length;
  const copy = `${batch.directory}-copy`;
  await cp(batch.directory, copy, { recursive: true });
  await assert.rejects(batch.start(), reconciliation(batch));
  await assert.rejects(batch.recover('job-1', copy), reconciliation(batch));
  await assert.rejects(batch.recover(), reconciliation(batch));
  await assert.rejects(batch.recover(''), reconciliation(batch));
  await assert.rejects(batch.recover('   '), reconciliation(batch));
  assert.equal(provider.calls.length, before);
  await assert.rejects(batch.recover('wrong'), reconciliation(batch));
  for (const change of [
    { src: [{ id: 'data', version: 'v2' }] },
    { params: { ...operation.params, model: 'other' } },
    { created_at: operation.created_at - 6 },
    { created_at: operation.created_at + 6 },
    { dst: [{ id: '', version: null }] },
  ]) {
    provider.lookup = () => ({ ...operation, ...change });
    await assert.rejects(batch.recover('job-1'), reconciliation(batch));
    assert.equal((await batch.state()).stage, 'uploaded');
  }
  provider.lookup = () => operation;
  assert.equal((await batch.recover('job-1')).stage, 'dispatched');
  assert.deepEqual(provider.calls.slice(before), ['GET /v1/operations/wrong', ...Array(6).fill('GET /v1/operations/job-1')]);
  await assert.rejects(readFile(batch.intent), { code: 'ENOENT' });
  await assert.rejects(batch.recover('wrong'), reconciliation(batch));
  const report = await batch.recover('job-1');
  assert.equal(report.terminalStatus, 'succeeded');
  assert.deepEqual(await batch.finalize(), report);
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

for (const fault of ['orphan intent', 'reservation only', 'corrupt reservation', 'different request', 'invalid time']) {
  test(`a legacy ${fault} stops both commands before any network call and preserves the records`, async (t) => {
    const batch = await uploadedExperiment(t);
    const { record, intent, reservation } = batch;
    const local = JSON.stringify(fault === 'invalid time' ? { ...record, preparedAt: 'bad' } : record);
    const durable = fault === 'corrupt reservation' ? '{' : fault === 'different request' ? JSON.stringify({ ...record, requestHash: 'other' }) : local;
    if (fault !== 'reservation only') await writeFile(intent, local);
    if (fault !== 'orphan intent') {
      await mkdir(dirname(reservation));
      await writeFile(reservation, durable);
    }
    await assert.rejects(batch.start(), reconciliation(batch));
    await assert.rejects(batch.recover('job-1'), reconciliation(batch));
    assert.deepEqual(batch.provider.calls, []);
    if (fault === 'reservation only') await assert.rejects(readFile(intent), { code: 'ENOENT' });
    else assert.equal(await readFile(intent, 'utf8'), local);
    if (fault === 'orphan intent') await assert.rejects(readFile(reservation), { code: 'ENOENT' });
    else assert.equal(await readFile(reservation, 'utf8'), durable);
  });
}

test('a damaged experiment state identifies the manifest and leaves both legacy claims untouched', async (t) => {
  const batch = await uploadedExperiment(t);
  await mkdir(dirname(batch.reservation));
  const original = JSON.stringify(batch.record);
  await writeFile(batch.reservation, original);
  await writeFile(batch.intent, original);
  await writeFile(join(batch.directory, 'state.json'), '{');
  await assert.rejects(batch.recover('job-1'), reconciliation(batch));
  await assert.rejects(batch.start(), reconciliation(batch));
  assert.deepEqual(batch.provider.calls, []);
  assert.equal(await readFile(batch.reservation, 'utf8'), original);
  assert.equal(await readFile(batch.intent, 'utf8'), original);
});

test('an interrupted dispatch state write identifies the operation for read-only recovery', async (t) => {
  const batch = await uploadedExperiment(t);
  const collision = join(batch.directory, `state.json.tmp-${process.pid}`);
  await writeFile(collision, 'existing temporary file', { flag: 'wx' });
  await assert.rejects(batch.start(), /recover-batch.*--operation-id job-1/u);
  assert.equal(await readFile(collision, 'utf8'), 'existing temporary file');
  assert.equal((await batch.state()).stage, 'uploaded');
  assert.deepEqual(JSON.parse(await readFile(batch.intent)), batch.record);
  assert.deepEqual(JSON.parse(await readFile(batch.reservation)), batch.record);
  await unlink(collision);
  await assert.rejects(batch.start(), reconciliation(batch));
  assert.equal((await batch.recover('job-1')).stage, 'dispatched');
  assert.equal((await batch.finalize()).terminalStatus, 'succeeded');
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

test('a busy state writer cannot lose its lock or trigger a new submission', async (t) => {
  const batch = await uploadedExperiment(t);
  const lock = join(batch.directory, 'state.json.lock');
  await writeFile(lock, 'unresolved owner', { flag: 'wx' });
  await assert.rejects(batch.start(), reconciliation(batch));
  assert.equal((await batch.state()).stage, 'uploaded');
  assert.equal(await readFile(lock, 'utf8'), 'unresolved owner');
  await unlink(lock);
  assert.equal((await batch.recover('job-1')).stage, 'dispatched');
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

test('a late recovery response cannot undo another recovery and finalization', async (t) => {
  const batch = await uploadedExperiment(t);
  batch.provider.submit = () => { throw new Error('lost reply'); };
  await assert.rejects(batch.start(), /lost reply/u);
  let completed;
  batch.provider.lookup = async () => {
    batch.provider.lookup = () => batch.operation;
    await batch.recover('job-1');
    await batch.finalize();
    completed = await batch.state();
    return { ...batch.operation, id: 'wrong' };
  };
  await assert.rejects(batch.recover('wrong'));
  assert.equal(completed.stage, 'complete');
  assert.deepEqual(await batch.state(), completed);
  assert.equal((await batch.finalize()).operationId, 'job-1');
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

test('a changed intent during the POST is preserved for reconciliation', async (t) => {
  const batch = await uploadedExperiment(t);
  const changed = { ...batch.record, requestHash: 'unrelated' };
  batch.provider.submit = async () => {
    await writeFile(batch.intent, JSON.stringify(changed));
    return batch.operation;
  };
  await assert.rejects(batch.start(), reconciliation(batch));
  assert.deepEqual(JSON.parse(await readFile(batch.intent)), changed);
  assert.equal((await batch.state()).stage, 'uploaded');
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

test('batch recovery rejects future or out-of-order provider events and preserves the original claim', async (t) => {
  const batch = await uploadedExperiment(t);
  const { operation, provider } = batch;
  const time = operation.created_at;
  provider.submit = () => { throw new Error('lost reply'); };
  await assert.rejects(batch.start(), /lost reply/u);
  for (const change of [
    { finished_at: time + 6 },
    { in_progress_at: time - 1 },
    { in_progress_at: time + 1, finished_at: time },
    { in_progress_at: time + 6, finished_at: null },
  ]) {
    provider.lookup = () => ({ ...operation, ...change });
    await assert.rejects(batch.recover('job-1'), reconciliation(batch));
    assert.deepEqual(JSON.parse(await readFile(batch.intent)), batch.record);
  }
  provider.lookup = () => ({ ...operation, finished_at: time + 5 });
  assert.equal((await batch.recover('job-1')).stage, 'dispatched');
  provider.lookup = () => ({ ...operation, finished_at: time + 6 });
  const report = await batch.finalize();
  assert.ok(report.errors.some(({ reason }) => reason === 'invalid-completion-time'));
  assert.equal(report.elapsedTimeMs, null);
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

test('a failed first reservation with no file permits an authorized restart', async (t) => {
  const batch = await uploadedExperiment(t);
  // Remove the empty registry just before its first exclusive file creation.
  await assert.rejects(batch.start({ now() {
    rmdirSync(dirname(batch.reservation));
    return batch.record.preparedAt;
  } }), /retry run-batch/u);
  await assert.rejects(readFile(batch.intent), { code: 'ENOENT' });
  await assert.rejects(readFile(batch.reservation), { code: 'ENOENT' });
  assert.deepEqual(batch.posts(), []);
  assert.equal((await batch.start()).stage, 'dispatched');
  assert.deepEqual(batch.posts(), ['POST /v1/operations']);
});

test('filesystem flow persists dispatch intent and recovery never redispatches', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sutura-quality-'));
  try {
    const prepared = prepareQualityExperiment(source(), core);
    let uploads = 0; let dispatches = 0; let loseResponse = true;
    const operation = { id: 'job-1', status: 'succeeded', sourceDataset: { id: 'data-1', version: 'v1' }, outputDataset: { id: 'out-1', version: 'v2' }, model: 'verified-model', completionWindow: '12h', createdAt: Date.parse('2026-09-08T00:00:00Z') / 1000, completedAt: Date.parse('2026-09-08T00:01:00Z') / 1000 };
    const client = {
      createDataset: async (value) => { uploads++; return { id: 'data-1', name: value.name, version: 'v1', status: 'READY' }; },
      getDataset: async () => ({ id: 'data-1', name: prepared.request.upload.name, version: 'v1', status: 'READY' }),
      getDatasetContent: async (id) => id === 'data-1' ? prepared.request.upload.rows : prepared.request.upload.rows.map((row) => output(row)),
      createBatchOperation: async () => { dispatches++; if (loseResponse) throw new Error('response lost'); return operation; },
      getOperation: async () => operation,
    };
    const run = (step, extra = {}) => executeQualityStep({ step, directory, core, client, dispatchRegistryDirectory: join(directory, 'registry'), now: () => loseResponse ? '2026-09-08T00:00:00Z' : '2026-09-08T00:01:00Z', ...extra });
    await run('prepare', { prepared });
    await assert.rejects(run('upload'), /authorization/u);
    await run('upload', { authorization: 'DATA-LAB-UPLOAD-APPROVED', requestHash: prepared.request.requestHash });
    await assert.rejects(run('run-batch', { authorization: 'BATCH-INFERENCE-SPEND-APPROVED', requestHash: prepared.request.requestHash }), /response lost/u);
    await assert.rejects(run('run-batch', { authorization: 'BATCH-INFERENCE-SPEND-APPROVED', requestHash: prepared.request.requestHash }), /recover|intent/u);
    loseResponse = false;
    await run('recover-batch', { operationId: 'job-1' });
    const report = await run('finalize');
    assert.equal(report.totalCostUsd > 0, true);
    assert.equal(report.elapsedTimeMs, 60_000);
    assert.equal(uploads, 1); assert.equal(dispatches, 1);
    assert.deepEqual(await run('finalize'), report);
    assert.equal(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')).stage, 'complete');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a copied experiment cannot reset the manifest dispatch reservation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sutura-quality-copy-'));
  try {
    const prepared = prepareQualityExperiment(source(), core);
    const registry = join(directory, 'registry');
    let calls = 0;
    const client = {
      createDataset: async (request) => ({ id: 'data', name: request.name, version: 'v1', status: 'READY' }),
      getDatasetContent: async () => prepared.request.upload.rows,
      createBatchOperation: async () => { calls++; throw new Error('ambiguous dispatch'); },
    };
    for (const suffix of ['first', 'second']) {
      const run = (step, extra = {}) => executeQualityStep({ step, directory: join(directory, suffix), dispatchRegistryDirectory: registry, core, client, ...extra });
      await run('prepare', { prepared });
      await run('upload', { authorization: 'DATA-LAB-UPLOAD-APPROVED', requestHash: prepared.request.requestHash });
      await assert.rejects(run('run-batch', { authorization: 'BATCH-INFERENCE-SPEND-APPROVED', requestHash: prepared.request.requestHash }), suffix === 'first' ? /ambiguous/u : /Manifest dispatch intent/u);
    }
    assert.equal(calls, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('terminal success with missing completion timing stays unknown and cannot select a prompt', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sutura-quality-time-'));
  try {
    const prepared = prepareQualityExperiment(source(), core);
    const operation = { id: 'job', status: 'succeeded', sourceDataset: { id: 'data', version: 'v1' }, outputDataset: { id: 'out', version: 'v2' }, model: 'verified-model', completionWindow: '12h', createdAt: Date.parse('2026-09-08T00:00:00Z') / 1000, completedAt: null };
    const client = {
      createDataset: async (value) => ({ id: 'data', name: value.name, version: 'v1', status: 'READY' }),
      getDatasetContent: async (id) => id === 'data' ? prepared.request.upload.rows : prepared.request.upload.rows.map((row) => output(row)),
      createBatchOperation: async () => operation,
      getOperation: async () => operation,
    };
    const run = (step, extra = {}) => executeQualityStep({ step, directory, core, client, dispatchRegistryDirectory: join(directory, 'registry'), now: () => '2026-09-08T00:00:00Z', ...extra });
    await run('prepare', { prepared });
    await run('upload', { authorization: 'DATA-LAB-UPLOAD-APPROVED', requestHash: prepared.request.requestHash });
    await run('run-batch', { authorization: 'BATCH-INFERENCE-SPEND-APPROVED', requestHash: prepared.request.requestHash });
    const report = await run('finalize');
    assert.equal(report.elapsedTimeMs, null);
    assert.ok(report.errors.some((error) => error.reason === 'missing-completion-time'));
    assert.throws(() => freezeQualitySelection(report, prepared.request), /complete/u);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
