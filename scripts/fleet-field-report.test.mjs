import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFleetFieldReport, publicFieldReport } from './fleet-field-report.mjs';
import { sealIncidentEvidence } from './fleet-incident-evidence.mjs';
import { sha, source, incident, input, nativeEvidence } from './fleet-qualification-fixture.mjs';

test('field report does not reread unrelated evidence for another attempt', () => {
  const { contract, record } = nativeEvidence();
  function keyReads(incidents) {
    let reads = 0;
    const evidence = { ...record, get incidentKey() { reads++; return record.incidentKey; } };
    const field = buildFleetFieldReport({ ...input, incidents, evidenceObservations: [evidence], verificationContracts: { 42: contract } });
    assert.equal(field.qualifiedIntegratedRecoveries, 1);
    assert.equal(field.qualificationUnknown, incidents.length - 1);
    return reads;
  }
  assert.equal(keyReads([incident, { ...incident, sourceAttempt: 2 }]), keyReads([incident]));
});

test('field report preserves tied contradictions in either order and keeps absent contracts unmeasured', () => {
  const { contract, record } = nativeEvidence();
  const failed = structuredClone(record);
  failed.proof.native[0].jobs[0].conclusion = 'failure';
  const tied = [record, sealIncidentEvidence(failed)];
  for (const evidenceObservations of [tied, tied.toReversed()]) {
    const field = buildFleetFieldReport({ ...input, evidenceObservations, verificationContracts: { 42: contract } });
    assert.equal(field.qualifiedRepairProposals, 0);
    assert.equal(field.qualifiedIntegratedRecoveries, 0);
    assert.equal(field.qualificationUnknown, 0);
    assert.equal(buildFleetFieldReport({ ...input, evidenceObservations }).qualificationUnknown, 1);
  }
});

test('field report checks integrity and collection times outside every selected key', () => {
  const { record } = nativeEvidence();
  const other = sealIncidentEvidence({ ...record, source: { ...source, sourceAttempt: 2 } });
  assert.throws(() => buildFleetFieldReport({ ...input, evidenceObservations: [record, { ...other, proofReferences: [] }] }), /integrity/u);
  assert.throws(() => buildFleetFieldReport({ ...input, evidenceObservations: [record, { ...other, observedAt: input.observedAt }] }), /postdates/u);
});

test('uses exactly24 elapsed days, retains UTC daily buckets and refuses wrapper-green repair attribution', () => {
  const result = buildFleetFieldReport(input);
  assert.equal(result.elapsedDays, 24); assert.equal(result.failuresPerDay, 1 / 24);
  assert.equal(result.daily.length, 24); assert.equal(result.daily.at(-1).failedAttempts, 1);
  assert.equal(result.qualifiedIntegratedRecoveries, 0);
  assert.equal(result.organicIntegratedRecovery, 'unmeasured');
  assert.equal(result.costPerVerifiedRecoveryUsd, null);
  assert.equal(result.status, 'PARTIAL');
});
test('late valid native evidence upgrades qualification and a later contradiction revokes it', () => {
  const { contract, record } = nativeEvidence();
  const valid = { ...input, evidenceObservations: [record], verificationContracts: { 42: contract } };
  assert.equal(buildFleetFieldReport(valid).qualifiedIntegratedRecoveries, 1);
  const later = structuredClone(record); later.observedAt = '2026-10-25T10:30:00.000Z'; later.proof.native[0].jobs[0].conclusion = 'failure';
  assert.equal(buildFleetFieldReport({ ...valid, evidenceObservations: [record, sealIncidentEvidence(later)] }).qualifiedIntegratedRecoveries, 0);
});
test('stale, incomplete and future collection do not claim complete observation', () => {
  for (const override of [{ collectedAt: '2026-10-23T00:00:00.000Z' }, { coverage: { complete: false } }, { collectedAt: '2026-10-26T00:00:00.000Z' }]) {
    assert.equal(buildFleetFieldReport({ ...input, ...override }).scan_complete, false);
  }
  assert.throws(() => buildFleetFieldReport({ ...input, window: { start: input.window.start, end: input.window.start } }), /window/u);
});
test('keeps inaccessible, old-pin and zero-opportunity installations represented', () => {
  const installations = [...input.installations, { repository: 'external/inaccessible', state: 'inaccessible' },
    { repository: 'external/idle', repositoryId: 77, state: 'active', inventoryComplete: true, actionShas: [sha('c')], workflows: [{ id: 11 }] }];
  const report = buildFleetFieldReport({ ...input, installations, postWindows: [{ repository: 'external/idle', workflowId: 11, startedAt: input.window.start, endedAt: input.window.end, completedRuns: 0, incidents: 0 }] });
  assert.equal(report.installations.length, 3);
  assert.equal(report.installations[1].disposition, 'unknown');
  assert.equal(report.installations[2].disposition, 'unexercised');
  assert.deepEqual(report.installations[2].actionShas, [sha('c')]);
  assert.equal(report.recurrenceControl, 'unmeasured');
});
test('attempts remain distinct, out-of-window incidents stay outside rates and public export contains no private identities', () => {
  const result = buildFleetFieldReport({ ...input, incidents: [incident, { ...incident, sourceAttempt: 2 }, { ...incident, sourceRunId: 101, sourceCompletedAt: '2026-09-01T00:00:00.000Z' }] });
  assert.equal(result.failedAttempts, 2); assert.equal(result.independentSourceRuns, 1);
  const publicResult = publicFieldReport(result);
  assert.doesNotMatch(JSON.stringify(publicResult), /example\/private|repositoryId|workflowId|sourceRunId|branch|actionShas/);
  assert.deepEqual(buildFleetFieldReport(input), buildFleetFieldReport(input));
});
test('public projection strips nested free text and validates numerical aggregate fields', () => {
  const report = buildFleetFieldReport(input);
  report.daily[0].privateLog = 'PRIVATE_NESTED';
  report.window.repository = 'PRIVATE_REPOSITORY';
  report.triggerBuckets.privateActor = 'PRIVATE_ACTOR';
  assert.doesNotMatch(JSON.stringify(publicFieldReport(report)), /PRIVATE_/);
  assert.throws(() => publicFieldReport({ ...report, failedAttempts: 'PRIVATE_COUNT' }), /count|number/u);
});
