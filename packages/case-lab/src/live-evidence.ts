import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseReplayBundle, replayBundle } from '@sutura/core';

import { canonicalJson, contentHash } from './canonical.js';
import { caseLabCase, isCaseLabOutcome } from './cases.js';
import { DEMO_REPOSITORY } from './dispatcher.js';
import { validateClaim, type LiveClaim } from './live-controller.js';
import { plainCaseFile, readReplayBundleFile } from './replay.js';
import { assertCaseLabResultPublicSafe, type CaseLabResult } from './result.js';
import { isRecord, readBoundedJson, SHA_PATTERN } from './util.js';

const repository = `repos/${DEMO_REPOSITORY}`;
const publicRepo = `https://github.com/${DEMO_REPOSITORY}`;
export const evidenceUrl = (id: string) => `https://raw.githubusercontent.com/${DEMO_REPOSITORY}/case-lab-results/evidence/${id}.json`;
export const runUrl = (id: number) => `${publicRepo}/actions/runs/${id}`;
const artifactUrl = (run: number, id: number) => `${runUrl(run)}/artifacts/${id}`;
export type GitHubRead = (path: string) => Promise<unknown>;

function requireEvidence(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new Error(`Live proof is incomplete. ${detail}`);
}
function row(value: unknown, label: string) {
  requireEvidence(isRecord(value), label);
  return value;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function read(dir: string, file: string) {
  return readBoundedJson(join(dir, file), 128 * 1024, file, message => new Error(message)).value;
}
function terminal(value: unknown, claim: LiveClaim) {
  const data = row(value, 'Missing terminal artifact');
  requireEvidence(canonicalJson(data.claim) === canonicalJson(claim) && isCaseLabOutcome(data.outcome)
    && typeof data.appSlug === 'string' && /^[A-Za-z0-9-]+$/u.test(data.appSlug), 'Terminal claim or outcome differs');
  return { outcome: data.outcome, appSlug: data.appSlug };
}

// Read the PR twice so a ref update while reading the diff cannot validate a different repair.
export async function verifyReceipt(api: GitHubRead, claim: LiveClaim, receipt: unknown, app: string) {
  const { repositoryId, monitorRunId, monitorAttempt, fixtureSha, fixtureBranch, sourceRunId } = claim;
  const data = row(receipt, 'Missing publication receipt');
  const source = row(data.source, 'Missing receipt source');
  const repair = row(data.publication, 'Missing published repair');
  requireEvidence(data.schemaVersion === 'sutura-publication-receipt-v1' && data.complete === true
    && data.outcome === 'fixed' && data.authorization === undefined && data.repositoryId === repositoryId
    && data.actionSha === claim.actionSha && data.runId === monitorRunId && data.attempt === monitorAttempt
    && source.runId === sourceRunId && source.attempt === claim.sourceAttempt && source.workflowId === claim.sourceWorkflowId
    && source.sha === fixtureSha && source.branch === fixtureBranch && positive(repair.prNumber)
    && typeof repair.headSha === 'string' && SHA_PATTERN.test(repair.headSha), 'Receipt identity differs');
  const run = row(await api(`actions/runs/${monitorRunId}/attempts/${monitorAttempt}`), 'Monitor absent');
  const path = '.github/workflows/case-lab.yml';
  requireEvidence(run.event === 'workflow_run' && run.id === monitorRunId && run.run_attempt === monitorAttempt
    && run.status === 'completed' && run.conclusion === 'success' && run.path === path && run.head_sha === claim.demoSha
    && positive(run.workflow_id) && run.workflow_id === data.workflowId && row(run.repository, 'Monitor repository').id === repositoryId
    && row(run.head_repository, 'Monitor head').id === repositoryId, 'Monitor attempt differs');
  const blob = row(await api(`contents/${path}?ref=${claim.demoSha}`), 'Missing workflow');
  requireEvidence(typeof blob.sha === 'string' && SHA_PATTERN.test(blob.sha) && blob.sha === data.workflowBlobSha, 'Workflow blob differs');
  const prPath = `pulls/${repair.prNumber}`;
  const pull = async () => {
    const pr = row(await api(prPath), 'Missing PR');
    const head = row(pr.head, 'Missing PR head');
    const base = row(pr.base, 'Missing PR base');
    requireEvidence(pr.number === repair.prNumber && pr.state === 'open' && head.sha === repair.headSha
      && head.ref === `sutura/fix-${sourceRunId}` && base.ref === fixtureBranch && base.sha === fixtureSha
      && row(head.repo, 'Repair repository').id === repositoryId && row(base.repo, 'Base repository').id === repositoryId
      && row(pr.user, 'Repair author').login === app + '[bot]' && positive(pr.changed_files) && pr.changed_files <= 2,
    'PR moved or has an unexpected owner');
    return pr.changed_files;
  };
  const count = await pull();
  const commit = row(await api(`commits/${repair.headSha}`), 'Missing commit');
  requireEvidence(commit.sha === repair.headSha && Array.isArray(commit.parents) && commit.parents.length === 1
    && commit.parents[0]?.sha === fixtureSha, 'Expected one fixture parent');
  const files = await api(`${prPath}/files?per_page=100&page=1`);
  requireEvidence(Array.isArray(files) && files.length === count, 'Incomplete repair diff');
  const diff = files.map(file => {
    const { filename, status, patch } = row(file, 'Missing file');
    requireEvidence(typeof filename === 'string' && /^[\w./@+-]{1,256}$/u.test(filename) && typeof status === 'string'
      && typeof patch === 'string', 'Missing diff bytes');
    return { filename, status, patch };
  });
  const bytes = JSON.stringify(diff);
  requireEvidence(Buffer.byteLength(bytes) <= 1_048_576 && createHash('sha256').update(bytes).digest('hex') === repair.diffDigest
    && await pull() === count, 'Diff changed during capture');
  return { pr: repair.prNumber, head: repair.headSha, paths: diff.map(file => file.filename), digest: contentHash(data) };
}

function oneArtifact(value: unknown, run: number, name: string) {
  const inventory = row(value, 'Missing artifact list');
  const items = inventory.artifacts;
  requireEvidence(Array.isArray(items) && items.length === inventory.total_count, 'Incomplete artifact list');
  const hits = items.filter(item => item?.name === name);
  if (!hits.length) return undefined;
  const artifact = hits[0];
  requireEvidence(hits.length === 1 && positive(artifact.id) && artifact.workflow_run?.id === run
    && artifact.expired === false && positive(artifact.size_in_bytes) && artifact.size_in_bytes <= 17 * 1024 * 1024, `Invalid or duplicate ${name}`);
  return { id: artifact.id as number, name };
}

export async function monitorArtifacts(claim: LiveClaim, api: GitHubRead, wait: () => Promise<void> = () => pause(5000), fixed = false) {
  const { monitorRunId, parentRunId, sourceRunId } = claim;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) await wait();
    const list = await api(`actions/runs/${monitorRunId}/artifacts?per_page=100`);
    const find = (name: string) => oneArtifact(list, monitorRunId, name);
    const handoff = find(`case-lab-terminal-${parentRunId}-${sourceRunId}`);
    const replay = find(`sutura-replay-${sourceRunId}.json`);
    const html = find(`sutura-case-file-${sourceRunId}.html`);
    const receipt = find(`sutura-publication-v1-${monitorRunId}-${claim.monitorAttempt}`);
    if (handoff && replay && html && (!fixed || receipt)) return { handoff, replay, html, receipt };
  }
  throw new Error('Monitor artifacts are missing');
}

function gh(args: string[]) {
  return execFileSync('gh', args, { timeout: 15_000, encoding: 'utf8', maxBuffer: 3 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
export const githubRead: GitHubRead = async path => JSON.parse(gh(['api', `${repository}/${path}`]));

async function collect(dir: string, output: string) {
  const claim = validateClaim(read(dir, 'claim.json'));
  const { monitorRunId } = claim;
  const items = await monitorArtifacts(claim, githubRead);
  const download = (name: string, file: string) => {
    const dest = join(dir, 'monitor-' + name);
    gh(['run', 'download', String(monitorRunId), '-R', DEMO_REPOSITORY, '--name', name, '--dir', dest]);
    const contents = readdirSync(dest, { withFileTypes: true });
    requireEvidence(contents.length === 1 && contents[0]?.isFile() && contents[0].name === file, `Unexpected ${name} contents`);
    return join(dest, file);
  };
  const copy = (name: string, file: string, target: string) => {
    const { value, bytes } = readBoundedJson(download(name, file), 128 * 1024, file, message => new Error(message));
    writeFileSync(join(dir, target), bytes, { flag: 'wx', mode: 0o600 });
    return value;
  };
  const { outcome, appSlug } = terminal(copy(items.handoff.name, 'terminal.json', 'terminal.json'), claim);
  const htmlPath = download(items.html.name, items.html.name);
  requireEvidence(statSync(htmlPath).size <= 16 * 1024 * 1024, 'Oversized case file');
  const html = readFileSync(htmlPath, 'utf8');
  requireEvidence(html.includes(`<title>Sutura case ${claim.sourceRunId}</title>`)
    && html.includes(`<body class="outcome-${outcome}">`), 'HTML case identity differs');
  const replay = download(items.replay.name, items.replay.name);
  let repairPr = '';
  let paths: string[] = [];
  if (outcome === 'fixed') {
    items.receipt ??= (await monitorArtifacts(claim, githubRead, undefined, true)).receipt;
    requireEvidence(items.receipt, 'Monitor did not produce the receipt');
    const name = items.receipt.name;
    const repair = await verifyReceipt(githubRead, claim, copy(name, name + '.json', 'receipt.json'), appSlug);
    repairPr = `${publicRepo}/pull/${repair.pr}`;
    paths = repair.paths;
  } else requireEvidence(!items.receipt, 'Unexpected repair receipt');
  appendFileSync(output, [`outcome=${outcome}`, `app-slug=${appSlug}`, `replay=${replay}`, `repair-pr=${repairPr}`,
    'repair-paths<<:PATHS:', ...paths, ':PATHS:', `case-artifact-url=${artifactUrl(monitorRunId, items.html.id)}`,
    `replay-artifact-url=${artifactUrl(monitorRunId, items.replay.id)}`, ''].join('\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename && process.argv[2] === 'collect') {
  await collect(process.env.RUNNER_TEMP!, process.env.GITHUB_OUTPUT!);
}

function checkBinding(result: CaseLabResult, claim: LiveClaim) {
  const links = result.links;
  requireEvidence(result.mode === 'live' && result.requestId === claim.requestId && result.caseId === claim.caseId
    && result.identity.demoSha === claim.demoSha && result.identity.controllerSha === claim.controllerSha
    && result.release.actionSha === claim.actionSha && result.caseFile?.repo === DEMO_REPOSITORY
    && result.caseFile.runId === String(claim.sourceRunId) && result.caseFile.runtime === caseLabCase(claim.caseId).runtime
    && result.caseFile.policy.baseSha === claim.demoSha && links.workflowRun === runUrl(claim.parentRunId)
    && links.ciRun === runUrl(claim.sourceRunId) && links.pullRequest === `${publicRepo}/pull/${claim.fixturePr}`
    && links.evidence === evidenceUrl(claim.requestId), 'Result is for a different request or source');
  for (const url of [links.replayBundleArtifact, links.caseFileArtifact]) {
    const artifact = Number(url?.split('/').at(-1));
    requireEvidence(positive(artifact) && url === artifactUrl(claim.monitorRunId, artifact), 'Wrong artifact owner');
  }
}

export function verifyReplay(claim: LiveClaim, bundle: ReturnType<typeof parseReplayBundle>, outcome: string) {
  const first = row(bundle.github.find(call => call.method === 'getWorkflowRun')?.result, 'Recorded source absent');
  requireEvidence(bundle.completeness.complete && bundle.repo === DEMO_REPOSITORY && bundle.runId === String(claim.sourceRunId)
    && bundle.actionSha === claim.actionSha && bundle.outcome === outcome && first.id === claim.sourceRunId
    && first.runAttempt === claim.sourceAttempt && first.headBranch === claim.fixtureBranch && first.headSha === claim.fixtureSha
    && first.repository === DEMO_REPOSITORY && first.event === 'workflow_dispatch' && first.conclusion === 'failure',
  'Replay source, release or outcome differs');
}

export async function makeProof(dir: string, result: CaseLabResult, path: string | undefined, api: GitHubRead,
  secrets: readonly (string | undefined)[]) {
  const claim = validateClaim(read(dir, 'claim.json'));
  const { outcome, appSlug } = terminal(read(dir, 'terminal.json'), claim);
  requireEvidence(path && outcome === result.outcome, 'A complete matching replay is required');
  checkBinding(result, claim);
  const { value, sha256 } = readReplayBundleFile(path);
  const bundle = parseReplayBundle(value);
  verifyReplay(claim, bundle, outcome);
  const { caseFile } = await replayBundle(bundle, { runtimeId: caseLabCase(claim.caseId).runtime });
  // Compare JSON as emitted by the released CLI. The live ledger and trace are deliberately omitted.
  requireEvidence(contentHash(plainCaseFile(caseFile)) === contentHash(result.caseFile), 'Reproduced case file differs');
  const observed = row(read(dir, 'native-ci.json'), 'Missing native evidence');
  const native = row(observed.native, 'Missing CI observation');
  requireEvidence(observed.schemaVersion === 'sutura-native-ci-v1' && observed.sourceRunId === String(claim.sourceRunId)
    && observed.fixtureSha === claim.fixtureSha && observed.checkUrl === (result.links.check ?? '')
    && observed.commentUrl === (result.links.refusalComment ?? ''), 'Native evidence origin differs');
  const inventory = await monitorArtifacts(claim, api, undefined, outcome === 'fixed');
  requireEvidence(result.links.caseFileArtifact === artifactUrl(claim.monitorRunId, inventory.html.id)
    && result.links.replayBundleArtifact === artifactUrl(claim.monitorRunId, inventory.replay.id), 'Artifact link differs');
  let fixed;
  if (outcome === 'fixed') {
    requireEvidence(inventory.receipt && native.status === 'success' && native.conclusion === 'success'
      && positive(native.runId) && positive(native.runAttempt) && native.event === 'pull_request'
      && native.workflow === '.github/workflows/ci.yml' && result.links.check, 'Native repair CI is unverified');
    const repair = await verifyReceipt(api, claim, read(dir, 'receipt.json'), appSlug);
    const created = row(bundle.github.find(call => call.method === 'createPullRequest')?.result, 'Recorded PR absent');
    const tip = bundle.github.find(call => call.method === 'getRefSha' && call.args[0] === `heads/sutura/fix-${claim.sourceRunId}`);
    const parents = bundle.github.find(call => call.method === 'getCommitParents' && call.args[0] === repair.head);
    requireEvidence(tip?.result === repair.head && Array.isArray(parents?.result)
      && parents.result.length === 1 && parents.result[0] === claim.fixtureSha
      && created.number === repair.pr && created.url === result.links.repairPullRequest, 'Recorded repair differs from the receipt');
    requireEvidence(native.headSha === repair.head
      && result.links.repairPullRequest === `${publicRepo}/pull/${repair.pr}`
      && canonicalJson(result.repairPaths) === canonicalJson(repair.paths), 'PR or path mismatch');
    fixed = { receiptSha256: repair.digest, repairPr: repair.pr, headSha: repair.head, runId: native.runId, attempt: native.runAttempt };
    await verifyNative(api, claim, fixed);
  } else requireEvidence(!inventory.receipt && !result.links.repairPullRequest && native.status === 'not-applicable', 'Unexpected repair');
  return assertCaseLabResultPublicSafe({
    schemaVersion: 'sutura-case-lab-evidence-v1', stage: 'verified', claim, resultHash: result.resultHash,
    workflowRun: result.links.workflowRun, release: result.release, outcome, replaySha256: sha256, fixed,
  }, secrets);
}

export function checkProof(result: CaseLabResult, value: unknown) {
  const proof = row(value, 'Missing live evidence');
  const claim = validateClaim(proof.claim);
  checkBinding(result, claim);
  requireEvidence(proof.schemaVersion === 'sutura-case-lab-evidence-v1' && proof.stage === 'verified'
    && proof.resultHash === result.resultHash && proof.outcome === result.outcome && proof.workflowRun === result.links.workflowRun
    && contentHash(proof.release) === contentHash(result.release) && typeof proof.replaySha256 === 'string'
    && /^[a-f0-9]{64}$/u.test(proof.replaySha256), 'Evidence differs from result');
  if (result.outcome === 'fixed') {
    const fixed = row(proof.fixed, 'Missing native proof');
    requireEvidence(positive(fixed.runId) && positive(fixed.attempt) && positive(fixed.repairPr) && typeof fixed.headSha === 'string'
      && SHA_PATTERN.test(fixed.headSha) && typeof fixed.receiptSha256 === 'string' && /^[a-f0-9]{64}$/u.test(fixed.receiptSha256)
      && result.links.repairPullRequest === `${publicRepo}/pull/${fixed.repairPr}`, 'Native proof differs');
  } else requireEvidence(proof.fixed === undefined, 'Unexpected fixed proof');
  return { claim, replaySha256: proof.replaySha256, fixed: proof.fixed };
}

export async function verifyLiveRuns(result: CaseLabResult, value: unknown, api: GitHubRead) {
  const { claim, fixed } = checkProof(result, value);
  const attempt = async (id: number, number: number, event: string, sha: string, conclusion: string, path: string) => {
    const run = row(await api(`actions/runs/${id}/attempts/${number}`), 'Missing live attempt');
    requireEvidence(run.id === id && run.run_attempt === number && run.event === event && run.head_sha === sha
      && run.path === '.github/workflows/' + path && run.status === 'completed' && run.conclusion === conclusion
      && row(run.repository, 'Missing repository').id === claim.repositoryId
      && row(run.head_repository, 'Missing head repository').id === claim.repositoryId, 'Live run differs');
    return run;
  };
  const parent = await attempt(claim.parentRunId, claim.parentAttempt, 'workflow_dispatch', claim.demoSha, 'success', 'case-lab.yml');
  const monitor = await attempt(claim.monitorRunId, claim.monitorAttempt, 'workflow_run', claim.demoSha, 'success', 'case-lab.yml');
  const python = caseLabCase(claim.caseId).runtime === 'python';
  const source = await attempt(claim.sourceRunId, claim.sourceAttempt, 'workflow_dispatch', claim.fixtureSha, 'failure',
    python ? 'matrix-fixture-ci.yml' : 'ci.yml');
  requireEvidence(parent.display_title === `Case Lab ${claim.requestId} ${claim.caseId}` && parent.head_branch === 'main'
    && monitor.display_title === `Case Lab monitor ${claim.sourceRunId}` && monitor.workflow_id === parent.workflow_id
    && source.workflow_id === claim.sourceWorkflowId && source.head_branch === claim.fixtureBranch, 'Run name or source differs');
  if (isRecord(fixed)) await verifyNative(api, claim, fixed);
}

async function verifyNative(api: GitHubRead, claim: LiveClaim, fixed: Record<string, unknown>) {
  const python = caseLabCase(claim.caseId).runtime === 'python';
  const path = '.github/workflows/ci.yml';
  const run = row(await api(`actions/runs/${fixed.runId}/attempts/${fixed.attempt}`), 'Missing native run');
  const workflow = row(await api('actions/workflows/ci.yml'), 'Missing native workflow');
  const blob = async (sha: string) => row(await api(`contents/${path}?ref=${sha}`), 'Missing CI blob').sha;
  const expected = await blob(claim.demoSha);
  requireEvidence(positive(workflow.id) && run.workflow_id === workflow.id && workflow.path === path && run.path === path
    && run.run_attempt === fixed.attempt && run.id === fixed.runId && run.event === 'pull_request'
    && run.head_sha === fixed.headSha && run.head_branch === `sutura/fix-${claim.sourceRunId}`
    && run.status === 'completed' && run.conclusion === 'success' && row(run.repository, 'Native repository').id === claim.repositoryId
    && row(run.head_repository, 'Native head').id === claim.repositoryId && typeof expected === 'string' && SHA_PATTERN.test(expected)
    && await blob(claim.fixtureSha) === expected && await blob(String(fixed.headSha)) === expected,
  'Native workflow or attempt differs');
  requireEvidence(Array.isArray(run.pull_requests) && run.pull_requests.some(pr => pr.number === fixed.repairPr
    && pr.head?.sha === fixed.headSha && pr.head.ref === run.head_branch && pr.base?.sha === claim.fixtureSha
    && pr.base.ref === claim.fixtureBranch), 'Wrong native PR');
  const jobs = row(await api(`actions/runs/${fixed.runId}/attempts/${fixed.attempt}/jobs?per_page=100`), 'Missing native jobs');
  const required = python ? ['Validate committed case identity', 'Run Python fixture'] : ['Run pnpm run test'];
  requireEvidence(Array.isArray(jobs.jobs) && jobs.total_count === jobs.jobs.length
    && jobs.jobs.every(job => job.status === 'completed' && job.conclusion === 'success')
    && jobs.jobs.some(job => job.name === 'test' && required.every(step =>
      job.steps?.some((s: { name: string; conclusion: string }) => s.name === step && s.conclusion === 'success'))),
  'Required test was not successful');
}
