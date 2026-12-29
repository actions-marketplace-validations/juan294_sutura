import { sealIncidentEvidence, verificationContractDigest } from './fleet-incident-evidence.mjs';
export const sha = letter => letter.repeat(40);
export const source = { repositoryId: 42, workflowId: 10, sourceRunId: 100, sourceAttempt: 1, sourceSha: sha('a'), branch: 'integration' };
export const incident = { schemaVersion: 'sutura-fleet-incident-v2', ...source, sourceCompletedAt: '2026-10-24T10:00:00.000Z', cause: 'fixed', state: 'sutura-green', monitorRunId: 200, actionSha: sha('b'), costCoverage: 'unavailable' };
export const input = { observedAt: '2026-10-25T12:00:00.000Z', collectedAt: '2026-10-25T11:00:00.000Z',
  window: { start: '2026-10-01T00:00:00.000Z', end: '2026-10-25T00:00:00.000Z' },
  scope: { startedAt: '2026-10-01T00:00:00.000Z', repositories: [{ repository: 'example/private', repositoryId: 42, workflowIds: [10] }] },
  coverage: { complete: true }, incidents: [incident], installations: [{ repository: 'example/private', repositoryId: 42, state: 'active', inventoryComplete: true, actionShas: [sha('b')], workflows: [{ id: 10 }] }] };
export function nativeEvidence() {
  const contract = { schemaVersion: 'sutura-native-verification-v1', repositoryId: 42, protected: true, fullRequired: true, baseBranch: 'integration',
    policySource: { repositoryId: 42, ref: 'refs/heads/integration', sha: sha('b'), path: '.github/native-obligations.json' },
    stages: { proposal: { event: 'pull_request', branchRole: 'repair-head', requiredJobs: [{ workflowId: 10, jobKey: 'test' }] }, integration: { event: 'push', branchRole: 'base', requiredJobs: [{ workflowId: 10, jobKey: 'test' }] } } };
  contract.policyDigest = verificationContractDigest(contract);
  const proof = { monitor: { repositoryId: 42, runId: 200, attempt: 1, sourceRunId: 100, sourceAttempt: 1, sourceSha: sha('a'), actionSha: sha('b'), outcome: 'fixed', complete: true,
    completedAt: '2026-10-24T11:00:00.000Z', publication: { prNumber: 5, headSha: sha('c'), diffDigest: 'd'.repeat(64) } },
    repairPr: { repositoryId: 42, number: 5, sourceRunId: 100, sourceAttempt: 1, sourceSha: sha('a'), sourceParentSha: sha('a'), headSha: sha('c'), headBranch: 'sutura/fix-100', baseBranch: 'integration', baseSha: sha('b'), diffDigest: 'd'.repeat(64), merged: true, integrationSha: sha('e') },
    native: ['proposal', 'integration'].map((stage, i) => ({ stage, repositoryId: 42, workflowId: 10, runId: 300 + i, attempt: 1, event: i ? 'push' : 'pull_request', branch: i ? 'integration' : 'sutura/fix-100',
      headSha: i ? sha('e') : sha('c'), testedSha: i ? sha('e') : sha('d'), mergeParents: i ? null : [sha('b'), sha('c')], status: 'completed', conclusion: 'success', jobsComplete: true,
      policyDigest: contract.policyDigest, policySourceSha: contract.policySource.sha, jobs: [{ jobKey: 'test', runId: 300 + i, attempt: 1, testedSha: i ? sha('e') : sha('d'), status: 'completed', conclusion: 'success' }] })) };
  const record = sealIncidentEvidence({ schemaVersion: 'sutura-incident-evidence-v1', source, observedAt: '2026-10-25T10:00:00.000Z', trigger: { event: 'push', actorId: 7, triggeringActorId: 7, authenticated: true },
    classificationRevision: 'sutura-incident-classification-v1', classification: null, policyDigest: contract.policyDigest,
    completeness: { collection: true, source: true, native: true, logs: true }, proof });
  return { contract, record };
}

export function qualificationFixture(count) {
  const { contract, record } = nativeEvidence();
  const incidents = Array.from({ length: count }, (_, i) => ({ ...incident, sourceRunId: 100 + i }));
  const evidenceObservations = [];
  for (const { sourceRunId } of incidents) {
    const source = { ...record.source, sourceRunId };
    for (let j = 0; j < 12; j++) {
      const proof = structuredClone(record.proof);
      proof.monitor.sourceRunId = proof.repairPr.sourceRunId = sourceRunId;
      proof.repairPr.headBranch = proof.native[0].branch = 'sutura/fix-' + sourceRunId;
      if (sourceRunId % 2 && j === 11) proof.native[0].jobs[0].conclusion = 'failure';
      const observedAt = new Date(Date.parse(record.observedAt) + j * 1000).toISOString();
      evidenceObservations.push(sealIncidentEvidence({ ...record, source, proof, observedAt }));
    }
  }
  return { ...input, incidents, verificationContracts: { 42: contract }, evidenceObservations, baselines: [] };
}
