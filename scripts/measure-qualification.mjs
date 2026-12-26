// Pass the audit checkout to run its own qualifier, ledger and worker against the same inputs.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { validateIncidentEvidence } from './fleet-incident-evidence.mjs';
import { qualifyFieldIncidents } from './fleet-field-report.mjs';
import { digest } from './fleet-incident-queue.mjs';
import { qualificationFixture, source } from './fleet-qualification-fixture.mjs';

const audit = process.argv[2] && resolve(process.argv[2], 'scripts');
// Load the ungrouped control independently even for a single-checkout comparison.
const { qualifyIncident } = await import(audit ? join(audit, 'fleet-incident-evidence.mjs') : './fleet-incident-evidence.mjs?control');
const median = values => values.toSorted((a, b) => a - b)[3];
const original = (sources, history, contracts) =>
  sources.map(source => qualifyIncident(source, history, contracts[source.repositoryId]));

const runs = [original, qualifyFieldIncidents];

function measure(fixture) {
  const { incidents, evidenceObservations, verificationContracts } = fixture;
  const sources = incidents.map(({ sourceRunId }) => ({ ...source, sourceRunId }));
  const history = [];
  for (const record of evidenceObservations) history.push(validateIncidentEvidence(record));
  const samples = [[], []];
  let expected;
  for (let pair = 0; pair <= 7; pair++) {
    for (const index of pair % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      const result = runs[index](sources, history, verificationContracts);
      const ms = performance.now() - start;
      expected ??= result;
      assert.deepEqual(result, expected);
      if (pair) samples[index].push(ms);
    }
  }
  assert.equal(expected.filter(item => item.integration === 'qualified').length, incidents.length / 2);
  const times = samples.map(median);
  const speedup = times[0] / times[1];
  console.log(JSON.stringify({ sources: incidents.length, samples, times, speedup, digest: digest(expected) }));

  return { fixture, sources, history, verificationContracts, expected, speedup };
}

function countVisits({ sources, history, verificationContracts, expected }) {
  // Each validated match also reads the key once. Exclude that pass and serialization from the work count.
  for (const run of runs) {
    let reads = 0;
    const counted = history.map(record => ({
      ...record, get incidentKey() { reads++; return record.incidentKey; }, toJSON() { return record; },
    }));
    assert.deepEqual(run(sources, counted, verificationContracts), expected);
    const visits = reads - history.length;
    console.log(run.name, 'grouping and filter visits', visits);
    assert.equal(visits, (run === original ? sources.length : 2) * history.length);
  }
}

async function project(scripts, fixture) {
  const { writeRecoveryLedger } = await import(join(scripts, 'fleet-recovery-ledger.mjs'));
  const { evaluateFleetDigest } = await import(join(scripts, 'fleet-digest-worker.mjs'));
  const output = await mkdtemp(join(tmpdir(), 'sutura-qualification-'));
  console.log('disposable ledger', output, scripts);
  try {
    const { verificationContracts, observedAt, scope } = fixture;
    const configPath = join(output, 'config.json');
    await writeFile(configPath, JSON.stringify({
      owner: 'example', repositories: ['example/private'], startedAt: scope.startedAt, verificationContracts,
    }));
    const start = performance.now();
    await writeRecoveryLedger(fixture, output, observedAt);
    const written = performance.now();
    // Fix the worker clock without adding a test option to the production command. No mail is configured.
    const options = process.env.NODE_OPTIONS;
    const clock = `import {mock} from 'node:test';mock.timers.enable({apis:['Date'],now:${Date.parse(observedAt)}});`;
    let decision;
    try {
      process.env.NODE_OPTIONS = '--import=data:text/javascript;base64,' + Buffer.from(clock).toString('base64');
      decision = await evaluateFleetDigest({ output, configPath, collectionFailed: false });
    } finally {
      if (options === undefined) delete process.env.NODE_OPTIONS;
      else process.env.NODE_OPTIONS = options;
    }
    const projected = performance.now();
    assert.equal(decision.status, 'blocked');
    const files = ['qualifications-v1.json', 'incidents-v2.jsonl', 'recovery-summary.json', 'scope-v2.json',
      'installations-v2.json', 'baselines-v2.json', 'post-windows-v2.json', 'weekly-digest/queue-current.json',
      'field-report-v1.json', 'field-report-public-v1.json'];
    const hashes = {};
    for (const file of files) {
      const bytes = await readFile(join(output, file), 'utf8');
      if (file === 'field-report-public-v1.json') assert.doesNotMatch(bytes, /example\/private|repositoryId|sourceRunId/u);
      if (file === 'field-report-v1.json') {
        const field = JSON.parse(bytes);
        assert.equal(field.observedAt, observedAt);
        assert.match(field.journalDigest, /^[a-f0-9]{64}$/u);
        assert.equal(field.qualifiedIntegratedRecoveries, fixture.incidents.length / 2);
      }
      hashes[file] = digest(bytes);
    }
    console.log(JSON.stringify({ sources: fixture.incidents.length, ledgerMs: written - start, digestMs: projected - written, hashes, decision }));
    return { hashes, decision };
  } finally { await rm(output, { recursive: true, force: true }); }
}

// Time both workloads before installing key getters or starting filesystem work.
const results = [600, 1000].map(count => measure(qualificationFixture(count)));
for (const result of results) countVisits(result);
const missed = [];
for (const { fixture, speedup } of results) {
  const count = fixture.incidents.length;
  if (speedup < (count === 600 ? 3 : 5)) missed.push(count);
  const candidate = await project(import.meta.dirname, fixture);
  if (audit) assert.deepEqual(candidate, await project(audit, fixture));
}
assert.deepEqual(missed, [], 'Qualification timing targets missed');
