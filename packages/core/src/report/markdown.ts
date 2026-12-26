import { groundingSummary } from './grounding-summary.js';
import { semanticSummary } from './semantic-summary.js';
import { auditCheckEvidence, auditCheckLabel, auditVoiceDisclosure } from './audit-status.js';
import type { CaseFile } from '../domain.js';
import type { ReplayOrchestrationConfig } from '../replay/bundle.js';
import {
  aggregateStageEvidence,
  counterfactualLede,
  diffSummary,
  escapeHtml,
  escapeMarkdown,
  formatConfidence,
  formatUsd,
  mergeGuidance,
  outcomeLabel,
  raceNote,
  recoverySummary,
  safeWebUrl,
  stageForRole,
  stoppedOnTriageBudget,
  triageSentence,
} from './format.js';

function renderDiagnosis(caseFile: CaseFile): string[] {
  const { diagnosis } = caseFile;
  const lines = [
    '### Diagnosis',
    '',
    `**${escapeMarkdown(diagnosis.class)}** · ${formatConfidence(diagnosis.confidence)} confidence`,
    '',
    `Failing command: <code>${escapeHtml(diagnosis.failingCmd)}</code>`,
    '',
    ...diagnosis.signals.map((signal) => `- ${escapeMarkdown(signal)}`),
    '',
    '> ' + escapeMarkdown(diagnosis.errorExcerpt),
  ];

  const grounding = diagnosis.grounding;
  if (grounding && !grounding.skipped && grounding.citations.length > 0) {
    lines.push('', '**Grounding**');
    for (const citation of grounding.citations) {
      const title = escapeMarkdown(citation.title);
      const snippet = escapeMarkdown(citation.snippet);
      const url = safeWebUrl(citation.url);
      lines.push(url ? `- [${title}](<${url}>) — ${snippet}` : `- ${title} — ${snippet}`);
    }
  }

  const selection = groundingSummary(grounding);
  if (selection.length) lines.push('', '**Grounding selection evidence**', '', ...selection.map(line => `- ${escapeMarkdown(line)}`));
  return lines;
}

function renderProcedure(caseFile: CaseFile): string[] {
  const lines = [
    '### Procedure',
    '',
    '| Candidate | Strategy | Held? | Note |',
    '| --- | --- | :---: | --- |',
  ];
  for (const result of caseFile.race) {
    lines.push(
      `| ${escapeMarkdown(result.candidate.id)} | ${escapeMarkdown(result.candidate.rationale)} | ${result.held ? 'YES' : 'NO'} | ${escapeMarkdown(raceNote(result))} |`,
    );
  }
  if (caseFile.race.length === 0) {
    lines.push('| — | No candidates were produced | NO | Repair cycle stopped |');
  }
  if (caseFile.search && caseFile.search.length > 0) {
    lines.push(
      '',
      '**Adaptive checkpoint lineage**',
      '',
      '| Node | Parent | Depth | Test | Policy | Terminal |',
      '| --- | --- | ---: | ---: | :---: | --- |',
      ...caseFile.search.map((node) =>
        `| ${escapeMarkdown(node.nodeId)} | ${escapeMarkdown(node.parentNodeId ?? 'baseline')} | ${node.depth} | ${node.testExitCode} | ${node.policyValid ? 'PASS' : 'FAIL'} | ${escapeMarkdown(node.terminalReason ?? 'frontier')} |`,
      ),
    );
  }
  const decisions=semanticSummary(caseFile.semanticDecisions);
  if(decisions.length) lines.push('', '**Semantic judgments (optional)**', '', ...decisions.map(line=>`- ${escapeMarkdown(line)}`));
  return lines;
}

function renderPathology(caseFile: CaseFile, legacyAuditPresentation = false): string[] {
  const lines = ['### Pathology', ''];
  if (!caseFile.audit) {
    lines.push('**NOT RUN** — no candidate survived for adversarial audit.');
    return lines;
  }

  lines.push(
    `**${caseFile.audit.approved ? 'PASS' : 'FAIL'}** — adversarial verdict`,
    '',
    '| Check | Result | Evidence |',
    '| --- | :---: | --- |',
  );
  for (const check of caseFile.audit.checks) {
    lines.push(
      `| ${escapeMarkdown(check.name)} | **${legacyAuditPresentation ? (check.passed ? 'PASS' : 'FAIL') : auditCheckLabel(check)}** | ${escapeMarkdown(legacyAuditPresentation ? (check.evidence ?? 'No evidence recorded') : auditCheckEvidence(check))} |`,
    );
  }
  const disclosure = auditVoiceDisclosure(caseFile.audit.checks);
  if (disclosure && !legacyAuditPresentation) lines.push('', disclosure);
  lines.push('', `> ${escapeMarkdown(caseFile.audit.reasoning)}`);
  return lines;
}

function renderCounterfactual(caseFile: CaseFile): string[] {
  const evidence = caseFile.counterfactual;
  if (!evidence || evidence.alternatives.length === 0) return [];
  const lines = [
    '### Counterfactual',
    '',
    escapeMarkdown(counterfactualLede(caseFile)),
    '',
    '| Alternative | Intent | Verdict | Gate | Rule |',
    '| --- | --- | :---: | --- | --- |',
  ];
  for (const item of evidence.alternatives) {
    lines.push(
      `| <code>${escapeHtml(item.id)}</code> | ${escapeMarkdown(item.intent)} | **${item.approved ? 'ACCEPTED' : 'REJECTED'}** | ${escapeMarkdown(item.rejectedBy?.gate ?? '—')} | ${escapeMarkdown(item.rejectedBy?.rule ?? '—')} |`,
    );
  }
  lines.push(
    '',
    `**Added cost:** ${evidence.cost.sandboxOperations} sandbox operations · ${evidence.cost.elapsedTimeSec.toFixed(3)} s elapsed · ${formatUsd(evidence.cost.inferenceUsd)} inference`,
  );
  return lines;
}

export interface ReportOptions {
  legacyAuditPresentation?: boolean;
  auditPresentation?: ReplayOrchestrationConfig['auditPresentation'];
}

function renderProcessRows(stages: CaseFile['stages'], byOperation: boolean): string[] {
  const entries = stages.filter(entry => entry.processState !== undefined || entry.metrics.wallTimeSec !== undefined);
  const counts = new Map<string, number>();
  if (byOperation) {
    for (const { operationId } of entries) {
      if (operationId?.trim()) counts.set(operationId, (counts.get(operationId) ?? 0) + 1);
    }
  }
  // Leave ambiguous rows in their original slots. Never reorder the stage graph.
  const rows = entries.map(entry => ({
    entry,
    key: entry.operationId && counts.get(entry.operationId) === 1 ? `${entry.stage} ${entry.operationId}` : '',
  }));
  const ordered = rows.filter(row => row.key).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  let next = 0;
  return rows.map(row => {
    const { entry, key } = row.key ? ordered[next++]! : row;
    const label = key || `${entry.stage} ${entry.attempt}`;
    const state = entry.processState === undefined ? 'termination unknown' : JSON.stringify(entry.processState);
    return `**Process evidence (${escapeMarkdown(label)}):** ${escapeMarkdown(state)}; wall ${entry.metrics.wallTimeSec ?? 'unknown'} s. Review the command deadline before a new authorized attempt.`;
  });
}

function renderDischarge(caseFile: CaseFile, options: ReportOptions): string[] {
  const totals = aggregateStageEvidence(caseFile);
  return [
    '### Discharge',
    '',
    `**Diff summary:** ${escapeMarkdown(diffSummary(caseFile))}`,
    '',
    `**Human merge check:** ${escapeMarkdown(mergeGuidance(caseFile))}`,
    '',
    `**Inference cost: ${formatUsd(caseFile.cost.totalUsd())}**`,
    '',
    `**Sandbox cost: ${formatUsd(totals.sandboxCostUsd)}** · operations ${totals.operationCount} · elapsed ${totals.elapsedTimeSec.toFixed(3)} s · CPU ${totals.cpuTimeSec.toFixed(3)} s · peak RSS ${totals.maxRssKb.toLocaleString('en-US')} KB`,
    '',
    `**Policy:** base <code>${escapeHtml(caseFile.policy.baseRef)}</code> at <code>${escapeHtml(caseFile.policy.baseSha)}</code> · policy <code>${escapeHtml(caseFile.policy.policySha)}</code>`,
    '',
    `**Runtime:** <code>${escapeHtml(caseFile.runtime)}</code>`,
    ...(caseFile.controllerWallTimeSec === undefined ? [] : [`**Controller wall time:** ${caseFile.controllerWallTimeSec.toFixed(3)} s, including preparation, waits and cancellation/drain.`]),
    ...renderProcessRows(caseFile.stages, !options.legacyAuditPresentation && options.auditPresentation !== 'typed-status-v1'),
  ];
}

function renderFooter(caseFile: CaseFile, artifactUrl?: string): string[] {
  const models = caseFile.cost.entries.map(
    (entry) => `${stageForRole(entry.role)} (${entry.role}): <code>${escapeHtml(entry.model)}</code>`,
  );
  const artifactLink = artifactUrl ? safeWebUrl(artifactUrl) : undefined;
  return [
    '---',
    '',
    `Models — ${models.length > 0 ? models.join(' · ') : 'no inference recorded'}`,
    '',
    artifactLink
      ? `[Open case-file artifact](<${artifactLink}>)`
      : 'Case-file artifact link pending workflow upload.',
  ];
}

export function renderComment(caseFile: CaseFile, artifactUrl?: string, options: ReportOptions = {}): string {
  const sections = [
    `## Sutura — Surgical Report`,
    '',
    `**${outcomeLabel(caseFile.outcome)}** · <code>${escapeHtml(caseFile.repo)}</code> · case <code>${escapeHtml(caseFile.runId)}</code>`,
    '',
    ...renderDiagnosis(caseFile),
    '',
    '### Triage',
    '',
    `**${triageSentence(caseFile)}**`,
  ];

  if (
    caseFile.outcome !== 'flaky-no-patch' &&
    caseFile.outcome !== 'infra-stop' &&
    !stoppedOnTriageBudget(caseFile)
  ) {
    sections.push(
      '',
      ...renderProcedure(caseFile),
      '',
      ...renderPathology(caseFile, options.legacyAuditPresentation),
    );
  }

  const recovery = recoverySummary(caseFile);
  if (recovery.length > 0) sections.push('', '### Diagnosis recovery', '', ...recovery.map((line) => `- ${escapeMarkdown(escapeHtml(line))}`));

  const counterfactual = renderCounterfactual(caseFile);
  if (counterfactual.length > 0) sections.push('', ...counterfactual);

  sections.push('', ...renderDischarge(caseFile, options));

  sections.push('', ...renderFooter(caseFile, artifactUrl));
  return sections.join('\n') + '\n';
}
