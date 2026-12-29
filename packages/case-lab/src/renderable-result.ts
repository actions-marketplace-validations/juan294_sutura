import { parseAuditCheckMetadata } from '@sutura/core/audit-status';
import { validateGroundingSelection } from '@sutura/core/grounding-evidence';
import { validateSemanticDecisions } from '@sutura/core/semantic-evidence';
import { expectationMet, isCaseLabCaseId, isCaseLabOutcome } from './cases.js';
import { LIVE_REQUEST_ID_PATTERN, isCaseLabMode, isPublicHttpsUrl } from './labels.js';
import type { CaseLabResult } from './result.js';

type Row = Record<string, unknown>;
const record = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string';
const optionalText = (value: unknown) => value === undefined || text(value);
const sha = (value: unknown) => text(value) && /^[a-f0-9]{40}$/u.test(value);
const digest = (value: unknown) => text(value) && /^[a-f0-9]{64}$/u.test(value);
const amount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const timestamp = (value: unknown) => text(value) && Number.isFinite(Date.parse(value));

function rows(value: unknown, limit: number, valid: (row: Row) => boolean): boolean {
  return Array.isArray(value) && value.length <= limit && value.every(row => record(row) && valid(row));
}

function githubLink(value: unknown, comment = false): boolean {
  if (!text(value) || value.length > 512) return false;
  // v1 refusal reports can point at a specific comment. The renderer keeps this fragment inert.
  const base = comment ? value.replace(/#issuecomment-\d{1,20}$/u, '') : value;
  if (!isPublicHttpsUrl(base) || base.includes('#')) return false;
  const url = new URL(base);
  return !url.search && (url.hostname === 'github.com' || (value === base && url.hostname === 'raw.githubusercontent.com'));
}

function diagnosis(value: unknown): boolean {
  if (!record(value) || !text(value.class) || !amount(value.confidence) || !text(value.failingCmd) ||
      !text(value.errorExcerpt) || !Array.isArray(value.signals) || value.signals.length > 256 || !value.signals.every(text)) return false;
  const { grounding } = value;
  return grounding === undefined || (record(grounding) && typeof grounding.skipped === 'boolean'
    && rows(grounding.citations, 32, cite => text(cite.title) && text(cite.url) && isPublicHttpsUrl(cite.url))
    && (grounding.selection === undefined || validateGroundingSelection(grounding.selection, grounding.citations)));
}

function recovery(value: unknown): boolean {
  return value === undefined || (record(value) && text(value.initialClass) && text(value.status) && text(value.reason)
    && text(value.observedCommand) && text(value.executedCommand)
    && rows(value.hypotheses, 3, h => text(h.id) && text(h.class) && text(h.intent) && (h.path === null || text(h.path))
      && text(h.status) && text(h.reason) && text(h.signal))
    && rows(value.authorizations, 2, grant => text(grant.kind) && text(grant.path) && optionalText(grant.strictKey)
      && text(grant.excerptSha256) && text(grant.probeId) && record(grant.baseline) && text(grant.baseline.kind)
      && text(grant.baseline.baselineImageId) && text(grant.baseline.policySha256)));
}

function audit(value: unknown): boolean {
  return value === undefined || (record(value) && typeof value.approved === 'boolean' && text(value.reasoning)
    && rows(value.checks, 64, check => {
      if (check.metadata !== undefined) {
        try { parseAuditCheckMetadata(check.metadata); } catch { return false; }
      }
      return text(check.name) && typeof check.passed === 'boolean' && optionalText(check.evidence);
    }));
}

function counterfactual(value: unknown): boolean {
  return value === undefined || (record(value) && optionalText(value.acceptedCandidateId) && record(value.cost)
    && amount(value.cost.sandboxOperations) && amount(value.cost.elapsedTimeSec) && amount(value.cost.inferenceUsd)
    && rows(value.alternatives, 8, item => text(item.id) && text(item.rationale) && Number.isFinite(item.testExitCode)
      && (item.intent === 'shortcut' || item.intent === 'plausible') && typeof item.approved === 'boolean'
      && (item.approved ? item.rejectedBy === undefined : record(item.rejectedBy) && text(item.rejectedBy.gate)
        && text(item.rejectedBy.rule) && text(item.rejectedBy.evidence))));
}

function caseFile(file: unknown, outcome: string): boolean {
  if (!record(file) || file.outcome !== outcome || (file.runtime !== 'node' && file.runtime !== 'python')) return false;
  const { policy, triage, verification, selectedCandidate } = file;
  return text(file.repo) && text(file.runId) && diagnosis(file.diagnosis) && audit(file.audit)
    && record(policy) && text(policy.baseRef) && text(policy.baseSha) && text(policy.policySha)
    && record(triage) && text(triage.status) && amount(triage.reproduced) && amount(triage.of)
    && text(triage.stopReason) && text(triage.methodVersion)
    && (selectedCandidate === undefined || (record(selectedCandidate) && text(selectedCandidate.id)))
    && rows(file.race, 64, entry => record(entry.candidate) && text(entry.candidate.id) && text(entry.candidate.diff)
      && text(entry.candidate.rationale) && text(entry.nodeId) && Number.isFinite(entry.exitCode)
      && typeof entry.held === 'boolean' && optionalText(entry.note))
    && (file.search === undefined || rows(file.search, 256, node => text(node.nodeId) && optionalText(node.parentNodeId)
      && optionalText(node.terminalReason) && amount(node.depth) && Number.isFinite(node.testExitCode)
      && typeof node.policyValid === 'boolean' && amount(node.changedFiles) && amount(node.diffBytes)))
    && (file.semanticDecisions === undefined || validateSemanticDecisions(file.semanticDecisions))
    && record(file.cost) && rows(file.cost.entries, 512, entry => text(entry.role)
      && amount(entry.inTok) && amount(entry.outTok) && amount(entry.usd))
    && rows(file.stages, 1024, stage => {
      const { metrics } = stage;
      return record(metrics) && [metrics.userCpuTimeSec, metrics.systemCpuTimeSec, metrics.maxRssKb]
        .every(value => value === undefined || amount(value));
    })
    && counterfactual(file.counterfactual) && recovery(file.recovery)
    && (verification === undefined || (record(verification) && recovery(verification.recovery) && record(verification.costs)
      && (verification.costs.sandbox === null || rows(verification.costs.sandbox, 1024, entry =>
        (entry.rawAmount === null || amount(entry.rawAmount)) && (entry.rawUnit === null || text(entry.rawUnit))))));
}

/** Check the fields the browser displays. Only the Node validator checks the content hash and evidence bindings. */
export function isRenderableResult(value: unknown, caseIds: readonly string[]): value is CaseLabResult {
  if (!record(value) || value.schemaVersion !== 'sutura-case-lab-result-v1' || !isCaseLabCaseId(value.caseId)
      || !caseIds.includes(value.caseId) || !isCaseLabMode(value.mode) || !text(value.requestId)
      || !isCaseLabOutcome(value.outcome) || !isCaseLabOutcome(value.expectedOutcome)) return false;
  const { mode, requestId, cost, release, identity, recordedFrom, replayedFrom, repairPaths } = value;
  return (mode === 'live' ? LIVE_REQUEST_ID_PATTERN.test(requestId) : requestId === mode + '-' + value.caseId)
    && digest(value.resultHash) && timestamp(value.createdAt) && (value.elapsedMs === undefined || amount(value.elapsedMs))
    && (repairPaths === undefined || (Array.isArray(repairPaths) && repairPaths.length <= 64 && repairPaths.every(text)))
    && value.matchesExpectation === expectationMet(value.caseId, value.outcome, value.expectedOutcome, repairPaths)
    && record(release) && text(release.version) && sha(release.actionSha)
    && record(identity) && sha(identity.controllerSha) && (identity.demoSha === undefined || sha(identity.demoSha))
    && record(cost) && (cost.status === 'observed' || cost.status === 'unavailable' || cost.status === 'partial')
    && (cost.inferenceUsd === null || amount(cost.inferenceUsd)) && (cost.sandboxUsd === null || amount(cost.sandboxUsd))
    && record(value.links) && Object.entries(value.links).every(([key, url]) => githubLink(url, key === 'refusalComment'))
    && (mode === 'recorded' ? record(recordedFrom) && text(recordedFrom.file) && digest(recordedFrom.resultHash)
      && sha(recordedFrom.subjectSha) && timestamp(recordedFrom.recordedAt) && githubLink(recordedFrom.runUrl) : recordedFrom === undefined)
    && (mode === 'replay' ? record(replayedFrom) && digest(replayedFrom.bundleSha256)
      && githubLink(replayedFrom.capturedRunUrl) : replayedFrom === undefined)
    && (value.caseFile === undefined || caseFile(value.caseFile, value.outcome));
}
