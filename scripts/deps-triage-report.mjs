import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

export function renderRun(run) {
  const lines = ['# Dependency triage', '', run.repository + ' · ' + run.state, '', 'Run ' + run.runId];
  if (run.reason) lines.push('', run.reason);
  if (run.class === 'major') lines.push('', '## Human review required', '');
  if (run.creation && run.cleanup?.status !== 'removed') lines.push('Retained worktree ' + run.creation.path);
  if (run.tracking) {
    const age = run.tracking.ageDays == null ? '' : ' · ' + run.tracking.ageDays + ' days';
    lines.push('Tracking ' + run.tracking.state + age + ' · ' + run.tracking.reason);
  }
  if (run.state === 'candidate-ready' && !run.cleanup && (!run.tracking || run.tracking.state === 'candidate-ready')) lines.push('Verified local branch ' + run.branch + ' · ' + run.candidateSha);
  else if (run.state === 'candidate-ready') lines.push('Recorded candidate commit ' + run.candidateSha);
  else if (run.withheldBundle) lines.push('Withheld Git bundle ' + run.withheldBundle + ' · ' + run.candidateSha + ' (local branch remains at base)');
  lines.push('API-equivalent usage ' + (run.costUsd == null ? 'unmeasured' : '$' + run.costUsd), '', '## Updates', '');
  const outcomes = new Map((run.outcomes ?? []).map(o => [o.key,o]));
  for (const update of run.updates) {
    const o = outcomes.get(update.key);
    lines.push('- ' + update.key + ' · ' + (o ? [o.outcome,o.citedPath,o.reason,...(o.commits ?? [])].filter(Boolean).join(' · ') : 'no validated outcome'));
  }
  if (!outcomes.size && run.engineClaims?.length) {
    lines.push('', '## Unverified engine claims', '');
    for (const claim of run.engineClaims) lines.push('- ' + claim.key + ' · ' + claim.outcome + ' · ' + claim.reason);
  }
  for (const key of run.queued ?? []) lines.push('- ' + key + ' · queued');
  for (const row of run.skipped ?? []) {
    const reason = row.reason === 'declined' ? 'declined at ' + row.version + ' · ' + row.citedPath : row.reason;
    lines.push('- ' + row.key + ' · skipped · ' + reason);
  }
  if (run.lockfilePeers?.length) lines.push('', 'Refresh the lockfile when integrating the second candidate. Related runs: ' + run.lockfilePeers.join(', '));
  if (run.cleanup) lines.push('Worktree cleanup ' + run.cleanup.status + ' · ' + run.cleanup.reason);
  for (const key of run.needsOwner ?? []) {
    const entry = run.attempts?.[key];
    const infrastructure = entry?.infrastructureHold && !entry.needsOwner;
    const label = infrastructure ? 'infrastructure-hold' : 'needs-owner';
    const reasons = infrastructure ? entry.infrastructureReasons : entry?.reasons;
    lines.push('- ' + key + ' · ' + label + ' · ' + (reasons ?? []).join(' / '),
      '  deps:triage -- retry --repo ' + run.repository + ' --update ' + key);
  }
  lines.push('', '## Gates', '');
  for (const g of run.gates ?? []) lines.push('- ' + g.name + ' · ' + g.status + ' · exit ' + g.code + ' · ' + g.durationMs + ' ms · ' + g.log);
  lines.push('', '## Changes outside manifests and lockfiles', '');
  for (const file of run.outsideManifests ?? []) lines.push('- ' + file.path + (file.sensitive ? ' · sensitive' : ''));
  for (const p of run.policy ?? []) if (!p.passed) lines.push('- ' + (p.check ?? p.name) + ' · ' + JSON.stringify(p.evidence ?? p));
  if (run.denials?.length) lines.push('', 'Denied tools', ...run.denials.map(d => '- ' + d.tool_name + ' ' + JSON.stringify(d.tool_input)));
  if (run.notes) lines.push('', run.notes);
  if (run.resources) lines.push('', 'Worker cleanup', ...run.resources.map(r => '- ' + r));
  if (run.state === 'failed(permission-denied)') lines.push('', 'Inspect engine-result.json for the denied tool and its arguments. The approved isolation boundary permits only the worker tool.');
  if (run.state === 'blocked(engine-auth)') lines.push('', 'Sign in with the configured Claude Max account and recheck claude auth status.');
  if (run.state === 'failed(safety)') lines.push('', 'Inspect the evidence before deps:triage resume.');
  return lines.join('\n') + '\n';
}

export async function writeReport(dir,run) {
  await writePrivateAtomic(join(dir,'report.json'),run);
  const tmp = join(dir,'.' + randomUUID() + '.md');
  await writeFile(tmp,renderRun(run),{mode:0o600,flag:'wx'});
  await rename(tmp,join(dir,'report.md'));
}
