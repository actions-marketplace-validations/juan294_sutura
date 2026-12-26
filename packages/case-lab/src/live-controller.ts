import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { attemptMarker, checkExternalId, REPAIR_BRANCH_PREFIX } from '@sutura/core';

import { caseLabCase, isCaseLabCaseId } from './cases.js';
import { DEMO_REPOSITORY } from './dispatcher.js';
import { LIVE_REQUEST_ID_PATTERN } from './labels.js';
import { DEMO_WORKFLOW_FILE, verifyPin } from './pin.js';
import { loadRelease } from './replay.js';
import { isRecord, SHA_PATTERN } from './util.js';

export interface LiveClaim {
  schemaVersion: 'sutura-case-lab-claim-v1';
  requestId: string; caseId: string; repositoryId: number;
  parentRunId: number; parentAttempt: number; demoSha: string; controllerSha: string; actionSha: string;
  fixtureBranch: string; fixtureSha: string; fixturePr: number;
  sourceWorkflowId: number; sourceRunId: number; sourceAttempt: number;
  monitorRunId: number; monitorAttempt: number;
}

const RESULTS = 'case-lab-results';
const WEB = 'https://github.com/' + DEMO_REPOSITORY;
const BASE = 'repos/' + DEMO_REPOSITORY + '/';
const runUrl = (id: number) => WEB + '/actions/runs/' + id;
const prUrl = (id: number) => WEB + '/pull/' + id;
type Read = (path: string) => unknown;
const positive = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const sha = (s: unknown): s is string => typeof s === 'string' && SHA_PATTERN.test(s);

function requireFact(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error('Case Lab: ' + reason);
}
function object(value: unknown): Record<string, unknown> {
  requireFact(isRecord(value), 'missing GitHub record');
  return value;
}

export function validateClaim(value: unknown): LiveClaim {
  const c = object(value);
  requireFact(Object.keys(c).length === 17 && c.schemaVersion === 'sutura-case-lab-claim-v1' &&
    typeof c.requestId === 'string' && LIVE_REQUEST_ID_PATTERN.test(c.requestId) && isCaseLabCaseId(c.caseId) &&
    c.fixtureBranch === `case-lab/${c.requestId}/${c.caseId}` &&
    [c.repositoryId, c.parentRunId, c.sourceRunId, c.sourceWorkflowId, c.fixturePr, c.monitorRunId].every(positive) &&
    new Set([c.parentRunId, c.sourceRunId, c.monitorRunId]).size === 3 &&
    [c.parentAttempt, c.sourceAttempt, c.monitorAttempt].every(attempt => attempt === 1) &&
    [c.controllerSha, c.actionSha, c.demoSha, c.fixtureSha].every(sha), 'invalid claim');
  return value as LiveClaim;
}

function repository(value: unknown, id: number) {
  return isRecord(value) && value.id === id && value.full_name === DEMO_REPOSITORY;
}

function run(value: unknown, repo: number, event: string, branch: string, head: string, path: string) {
  const r = object(value);
  requireFact(positive(r.id) && positive(r.workflow_id) && r.run_attempt === 1 && r.event === event &&
    r.head_branch === branch && r.head_sha === head && r.path === path &&
    repository(r.repository, repo) && repository(r.head_repository, repo), 'unexpected workflow run or attempt');
  return r;
}

function sourceFailure(value: unknown, c: LiveClaim) {
  const python = caseLabCase(c.caseId).runtime === 'python';
  const file = python ? 'matrix-fixture-ci.yml' : 'ci.yml';
  const source = run(value, c.repositoryId, 'workflow_dispatch', c.fixtureBranch, c.fixtureSha, '.github/workflows/' + file);
  requireFact(source.id === c.sourceRunId && source.workflow_id === c.sourceWorkflowId &&
    source.status === 'completed' && source.conclusion === 'failure' &&
    (!python || source.display_title === 'Matrix fixture CI python-repair'), 'unexpected source failure');
  return file;
}

function verifyFailure(c: LiveClaim, read: Read) {
  const source = 'actions/runs/' + c.sourceRunId;
  const file = sourceFailure(read(source), c);
  const workflow = object(read('actions/workflows/' + file));
  const path = '.github/workflows/' + file;
  const blob = object(read(`contents/${path}?ref=${c.demoSha}`)).sha;
  requireFact(workflow.id === c.sourceWorkflowId && workflow.path === path && sha(blob) &&
    object(read(`contents/${path}?ref=${c.fixtureSha}`)).sha === blob, 'source workflow changed');
  const response = object(read(source + '/attempts/1/jobs?per_page=100'));
  requireFact(response.total_count === 1 && Array.isArray(response.jobs) && response.jobs.length === 1, 'ambiguous source jobs');
  const job = object(response.jobs[0]);
  requireFact(job.name === 'test' && job.status === 'completed' && job.conclusion === 'failure' &&
    Array.isArray(job.steps), 'missing failed test job');
  const steps = job.steps.map(object);
  const python = file === 'matrix-fixture-ci.yml';
  const failed = steps.filter(s => s.conclusion === 'failure');
  const test = python ? 'Run Python fixture' : 'Run pnpm run test';
  requireFact(failed.length === 1 && failed[0]!.name === test, 'failure was not the fixture test');
  const setup = steps.slice(0, steps.indexOf(failed[0]!));
  const required = python ? ['Validate committed case identity'] :
    ['Run pnpm install --frozen-lockfile', 'Run pnpm run typecheck', 'Run pnpm run lint'];
  requireFact(setup.every(s => s.conclusion === 'success' || s.conclusion === 'skipped') &&
    required.every(name => setup.some(s => s.name === name && s.conclusion === 'success')), 'incomplete fixture setup');
  if (python) {
    const marker = object(read('contents/.matrix-case.json?ref=' + c.fixtureSha));
    requireFact(marker.encoding === 'base64' && typeof marker.content === 'string', 'missing Python marker');
    const data = object(JSON.parse(Buffer.from(marker.content, 'base64').toString()));
    requireFact(data.caseId === c.caseId && data.fixtureId === caseLabCase(c.caseId).placeboCaseId, 'wrong Python fixture');
  }
}

function parentRun(c: LiveClaim, read: Read) {
  const parent = run(read('actions/runs/' + c.parentRunId), c.repositoryId, 'workflow_dispatch', 'main', c.demoSha, DEMO_WORKFLOW_FILE);
  requireFact(parent.id === c.parentRunId && parent.display_title === `Case Lab ${c.requestId} ${c.caseId}` &&
    parent.status === 'in_progress' && object(object(read('git/ref/heads/main')).object).sha === c.demoSha,
  'controller inactive or main changed');
  return parent;
}

function monitorRun(value: unknown, sourceId: number, head: string, repositoryId: number) {
  const monitor = run(value, repositoryId, 'workflow_run', 'main', head, DEMO_WORKFLOW_FILE);
  requireFact(monitor.display_title === 'Case Lab monitor ' + sourceId, 'unrelated monitor');
  return monitor;
}

function ownedPr(value: unknown, c: Pick<LiveClaim, 'repositoryId'>, number: number, ref: string, head: string, base: string, baseSha: string, login: string) {
  const pr = object(value), tip = object(pr.head), target = object(pr.base), author = object(pr.user);
  requireFact(pr.number === number && pr.state === 'open' && author.login === login && author.type === 'Bot' &&
    repository(tip.repo, c.repositoryId) && repository(target.repo, c.repositoryId) && tip.ref === ref && tip.sha === head &&
    target.ref === base && target.sha === baseSha, 'unproven or moved pull request');
}

// A committed push identifies the immutable fixture. A lost PR reply permits one read, never another create.
export function recoverFixture(c: Pick<LiveClaim, 'repositoryId' | 'fixtureBranch' | 'fixtureSha' | 'demoSha'>, read: Read) {
  const rows = read('pulls?state=open&base=main&per_page=2&head=' + encodeURIComponent(DEMO_REPOSITORY.split('/')[0] + ':' + c.fixtureBranch));
  requireFact(Array.isArray(rows) && rows.length === 1 && positive(rows[0]?.number), 'fixture PR unconfirmed, reconcile the branch');
  ownedPr(rows[0], c, rows[0].number, c.fixtureBranch, c.fixtureSha, 'main', c.demoSha, 'github-actions[bot]');
  return prUrl(rows[0].number);
}

function verifyTip(read: Read, ref: string, head: string, parent: string) {
  const commit = object(read('commits/' + head));
  requireFact(commit.sha === head && Array.isArray(commit.parents) && commit.parents.length === 1 &&
    object(commit.parents[0]).sha === parent && object(object(read('git/ref/heads/' + ref)).object).sha === head,
  'branch or parent changed');
}

/** Both jobs verify the same authenticated state. Only the monitor has the original triggering event. */
export function verifyAdmission(c: LiveClaim, sourceEvent: unknown, read: Read): void {
  validateClaim(c);
  sourceFailure(sourceEvent, c);
  verifyFailure(c, read);
  verifyTip(read, c.fixtureBranch, c.fixtureSha, c.demoSha);
  ownedPr(read('pulls/' + c.fixturePr), c, c.fixturePr, c.fixtureBranch, c.fixtureSha, 'main', c.demoSha, 'github-actions[bot]');
  const monitor = monitorRun(read('actions/runs/' + c.monitorRunId), c.sourceRunId, c.demoSha, c.repositoryId);
  requireFact(monitor.id === c.monitorRunId && monitor.status === 'in_progress' &&
    parentRun(c, read).workflow_id === monitor.workflow_id, 'monitor inactive or workflow identity differs');
}

export function electMonitor(value: unknown, sourceId: number, head: string, repositoryId: number, seen?: (id: number) => void): number | undefined {
  const response = object(value);
  requireFact(Array.isArray(response.workflow_runs) && response.workflow_runs.length === response.total_count, 'incomplete monitor list');
  const matches = response.workflow_runs.map(object).filter(r => r.display_title === 'Case Lab monitor ' + sourceId);
  if (!matches.length) return undefined;
  requireFact(matches.length === 1, 'ambiguous monitors');
  const match = monitorRun(matches[0], sourceId, head, repositoryId);
  seen?.(Number(match.id));
  requireFact(['queued', 'in_progress', 'requested', 'waiting', 'pending'].includes(String(match.status)), 'monitor already stopped');
  return match.status === 'in_progress' ? Number(match.id) : undefined;
}

async function until<T>(deadline: number, read: () => T | undefined, now = Date.now, pause: (ms: number) => Promise<void> = sleep): Promise<T> {
  while (now() < deadline) {
    const value = read();
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (value !== undefined) return value;
    await pause(Math.min(5000, remaining));
  }
  throw new Error('Case Lab wait expired. Retain active resources for reconciliation.');
}

export async function waitForClaim(id: number, read: () => unknown, now = Date.now, pause: (ms: number) => Promise<void> = sleep): Promise<LiveClaim> {
  const c = validateClaim(await until(now() + 120_000, read, now, pause));
  requireFact(c.monitorRunId === id, 'another monitor owns this request');
  return c;
}

function git(root: string, dir: string, args: string[], input?: string) {
  return execFileSync('git', args, {
    cwd: root, env: { ...process.env, GIT_INDEX_FILE: join(dir, 'results.index') }, encoding: 'utf8',
    timeout: 20_000, maxBuffer: 5 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], input: input ?? '',
  });
}

function resultsHead(root: string, dir: string, requestId: string, expected?: string) {
  const cmd = (...args: string[]) => git(root, dir, args).trim();
  cmd('fetch', '--no-tags', 'origin', 'refs/heads/' + RESULTS);
  const head = cmd('rev-parse', 'FETCH_HEAD');
  const name = requestId + '.json';
  const claimPath = 'requests/' + name;
  const paths = ['results/' + name, 'evidence/' + name];
  if (expected === undefined) paths.push(claimPath);
  else requireFact(git(root, dir, ['show', head + ':' + claimPath]) === expected, 'claim ownership changed');
  requireFact(!cmd('ls-tree', '--name-only', head, '--', ...paths), 'request already claimed or published');
  return head;
}

// An isolated index keeps the fetched results tree out of the trusted checkout. One normal push
// creates all files together. Never rebase or resend if the remote moved or the reply was lost.
export function createRecord(root: string, dir: string, kind: 'claim' | 'result' | 'failure', claim: LiveClaim,
  readBack: (path: string) => string) {
  const bytes = JSON.stringify(validateClaim(claim)) + '\n';
  const head = resultsHead(root, dir, claim.requestId, kind === 'claim' ? undefined : bytes);
  const files = new Map<string, string>();
  const name = '/' + claim.requestId + '.json';
  if (kind === 'claim') files.set('requests' + name, bytes);
  else {
    files.set('evidence' + name, readFileSync(join(dir, kind === 'failure' ? 'failure.json' : 'evidence.json'), 'utf8'));
    if (kind === 'result') files.set('results' + name, readFileSync(join(dir, 'result.json'), 'utf8'));
  }
  git(root, dir, ['read-tree', head]);
  for (const [path, content] of files) {
    const blob = git(root, dir, ['hash-object', '-w', '--stdin'], content).trim();
    git(root, dir, ['update-index', '--add', '--cacheinfo', '100644', blob, path]);
  }
  const tree = git(root, dir, ['write-tree']).trim();
  const commit = git(root, dir, ['commit-tree', tree, '-p', head, '-m', `case-lab: ${kind} ${claim.requestId}`]).trim();
  try { git(root, dir, ['push', 'origin', commit + ':refs/heads/' + RESULTS]); }
  catch {
    for (const [path, content] of files) {
      requireFact(readBack(path) === content, 'push unconfirmed, reconcile the results branch');
    }
  }
}

function gh(...args: string[]) {
  return execFileSync('gh', args, { timeout: 10_000, maxBuffer: 5 * 1024 * 1024,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}
const api: Read = path => JSON.parse(gh('api', BASE + path));
const raw = (path: string, ref: string) => gh('api', '-H', 'Accept: application/vnd.github.raw+json', `${BASE}contents/${path}?ref=${ref}`);
const readBack = (path: string) => raw(path, RESULTS);

function trustedWorkflow(env: NodeJS.ProcessEnv) {
  requireFact(env.GITHUB_REPOSITORY === DEMO_REPOSITORY && env.GITHUB_RUN_ATTEMPT === '1' &&
    env.GITHUB_REF === 'refs/heads/main' && sha(env.GITHUB_SHA) && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
    env.CASE_LAB_ENABLED === 'true', 'disabled or untrusted invocation');
  const pins = verifyPin(raw(DEMO_WORKFLOW_FILE, env.GITHUB_SHA), loadRelease());
  requireFact(pins.controllerSha === env.SUTURA_CONTROLLER_SHA && pins.usesSha === env.SUTURA_ACTION_SHA, 'pin mismatch');
  requireFact(object(object(api('git/ref/heads/main')).object).sha === env.GITHUB_SHA, 'main changed');
}

const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

function admittedIdentity(c: LiveClaim, env: NodeJS.ProcessEnv) {
  requireFact(c.repositoryId === Number(env.GITHUB_REPOSITORY_ID) && c.demoSha === env.GITHUB_SHA &&
    c.controllerSha === env.SUTURA_CONTROLLER_SHA && c.actionSha === env.SUTURA_ACTION_SHA, 'claim differs from trusted workflow');
}

async function admit(env: NodeJS.ProcessEnv) {
  const source = object(object(json(env.GITHUB_EVENT_PATH!)).workflow_run);
  const [, requestId, caseId] = String(source.head_branch).split('/');
  requireFact(env.GITHUB_EVENT_NAME === 'workflow_run' && requestId && LIVE_REQUEST_ID_PATTERN.test(requestId) &&
    isCaseLabCaseId(caseId) && source.head_branch === `case-lab/${requestId}/${caseId}` && source.event === 'workflow_dispatch' &&
    source.conclusion === 'failure' && source.run_attempt === 1 && repository(source.head_repository, Number(env.GITHUB_REPOSITORY_ID)),
  'unexpected triggering event');
  const c = await waitForClaim(Number(env.GITHUB_RUN_ID), () => {
    let bytes: string;
    try { bytes = readBack('requests/' + requestId + '.json'); } catch { return undefined; }
    return JSON.parse(bytes);
  });
  requireFact(c.requestId === requestId && c.caseId === caseId, 'claim does not belong to this request');
  admittedIdentity(c, env);
  verifyAdmission(c, source, api);
  trustedWorkflow(env);
  writeFileSync(join(env.RUNNER_TEMP!, 'claim.json'), JSON.stringify(c) + '\n', { flag: 'wx' });
  appendFileSync(env.GITHUB_OUTPUT!, `parent=${c.parentRunId}\nsource=${c.sourceRunId}\nruntime=${caseLabCase(caseId).runtime}\n`);
}

async function elect(env: NodeJS.ProcessEnv, dir: string, deadline: number) {
  trustedWorkflow(env);
  const sourceId = Number(env.CI_RUN_ID);
  const source = object(api('actions/runs/' + sourceId));
  const repo = Number(env.GITHUB_REPOSITORY_ID);
  const parent = Number(env.GITHUB_RUN_ID), demoSha = env.GITHUB_SHA!;
  const started = object(api('actions/runs/' + parent)).created_at;
  requireFact(typeof started === 'string' && Number.isFinite(Date.parse(started)), 'unknown parent start');
  const filter = new URLSearchParams({ event: 'workflow_run', head_sha: demoSha, created: '>=' + started, per_page: '100' });
  let candidate: number | undefined;
  const monitorRunId = await until(Math.min(deadline, Date.now() + 120_000), () => {
    const runs = api('actions/workflows/case-lab.yml/runs?' + filter);
    return electMonitor(runs, sourceId, demoSha, repo, id => {
      if (id === candidate) return;
      appendFileSync(env.GITHUB_STEP_SUMMARY!, `Monitor ${runUrl(id)}\n\n`);
      requireFact(candidate === undefined, 'monitor changed during election');
      candidate = id;
    });
  });
  const claim = validateClaim({
    schemaVersion: 'sutura-case-lab-claim-v1', requestId: env.REQUEST_ID, caseId: env.CASE_ID, repositoryId: repo,
    parentRunId: parent, parentAttempt: 1, demoSha, controllerSha: env.SUTURA_CONTROLLER_SHA, actionSha: env.SUTURA_ACTION_SHA,
    fixtureBranch: env.CASE_BRANCH, fixtureSha: env.FIXTURE_SHA, fixturePr: Number(env.PR_URL?.split('/').at(-1)),
    sourceWorkflowId: source.workflow_id, sourceRunId: sourceId, sourceAttempt: 1, monitorRunId, monitorAttempt: 1,
  });
  verifyAdmission(claim, source, api);
  requireFact(Date.now() < deadline, 'controller budget exhausted');
  createRecord(process.cwd(), dir, 'claim', claim, readBack);
  writeFileSync(join(dir, 'claim.json'), JSON.stringify(claim) + '\n', { flag: 'wx' });
}

async function observeMonitor(c: LiveClaim, deadline: number, read: Read) {
  await until(deadline, () => {
    let data: unknown;
    try { data = read('actions/runs/' + c.monitorRunId); } catch { return undefined; }
    const monitor = monitorRun(data, c.sourceRunId, c.demoSha, c.repositoryId);
    requireFact(monitor.id === c.monitorRunId, 'monitor changed');
    if (monitor.status !== 'completed') return undefined;
    requireFact(monitor.conclusion === 'success', 'monitor failed, inspect the run before cleanup');
    return true;
  });
}

// An Action can open a PR and fail before producing a receipt. A recovered link is for
// reconciliation only. It never authorizes cleanup or a fixed result.
export function failedMonitor(c: LiveClaim, read: Read): { reason: string; repairPullRequest?: string } {
  let reason = 'monitor completion unconfirmed';
  try {
    const monitor = monitorRun(read('actions/runs/' + c.monitorRunId), c.sourceRunId, c.demoSha, c.repositoryId);
    requireFact(monitor.id === c.monitorRunId && monitor.status === 'completed' && typeof monitor.conclusion === 'string',
      'monitor active or changed');
    reason = monitor.conclusion === 'success' ? 'monitor evidence incomplete' :
      monitor.conclusion === 'cancelled' ? 'monitor cancelled' : 'monitor failed';
    const checks = object(read('commits/' + c.fixtureSha + '/check-runs?per_page=100'));
    requireFact(Array.isArray(checks.check_runs) && checks.total_count === checks.check_runs.length, 'incomplete check list');
    const id = String(c.sourceRunId);
    const matches = checks.check_runs.map(object).filter(check => check.head_sha === c.fixtureSha &&
      check.external_id === checkExternalId(DEMO_REPOSITORY, id));
    requireFact(matches.length === 1, 'source check unconfirmed');
    const app = object(matches[0]!.app);
    requireFact(positive(app.id) && typeof app.slug === 'string' && /^[A-Za-z0-9-]+$/u.test(app.slug), 'source App unconfirmed');
    const ref = REPAIR_BRANCH_PREFIX + id;
    const head = encodeURIComponent(DEMO_REPOSITORY.split('/')[0] + ':' + ref);
    const rows = read('pulls?state=open&per_page=2&head=' + head + '&base=' + encodeURIComponent(c.fixtureBranch));
    requireFact(Array.isArray(rows) && rows.length === 1, 'repair PR unconfirmed');
    const pr = object(rows[0]), tip = object(pr.head).sha;
    requireFact(positive(pr.number) && sha(tip) && typeof pr.body === 'string' && pr.body.startsWith(attemptMarker(id) + '\n'),
      'missing repair marker');
    ownedPr(pr, c, pr.number, ref, tip, c.fixtureBranch, c.fixtureSha, app.slug + '[bot]');
    verifyTip(read, ref, tip, c.fixtureSha);
    return { reason, repairPullRequest: prUrl(pr.number) };
  } catch { return { reason }; }
}

interface CleanupTarget {
  number: number; ref: string; head: string; base: string; baseSha: string; login: string;
}

// Inspect the whole head before touching a PR. A held run may be reported as completed.
export function retirement(c: LiveClaim, target: CleanupTarget, read: Read, summary?: (message: string) => void) {
  const { number, ref, head, base, baseSha, login } = target;
  ownedPr(read('pulls/' + number), c, number, ref, head, base, baseSha, login);
  requireFact(object(object(read('git/ref/heads/' + ref)).object).sha === head, 'branch moved');
  const runs = object(read('actions/runs?head_sha=' + head + '&per_page=100'));
  requireFact(Array.isArray(runs.workflow_runs) && runs.total_count === runs.workflow_runs.length, 'incomplete run inventory');
  const held: number[] = [];
  for (const value of runs.workflow_runs) {
    const run = object(value);
    requireFact(positive(run.id) && run.head_branch === ref && run.head_sha === head &&
      repository(run.repository, c.repositoryId) && repository(run.head_repository, c.repositoryId), 'run identity differs');
    if (run.status === 'completed' && typeof run.conclusion === 'string' && run.conclusion !== 'action_required') continue;
    summary?.('Run observed before cleanup ' + runUrl(run.id));
    requireFact((run.status === 'action_required' || (run.status === 'completed' && run.conclusion === 'action_required')) &&
      run.event === 'pull_request' && Array.isArray(run.pull_requests) && run.pull_requests.length === 1,
    'run active or held association missing');
    const association = object(run.pull_requests[0]);
    const tip = object(association.head), parent = object(association.base);
    requireFact(association.number === number && tip.ref === ref && tip.sha === head && parent.ref === base &&
      parent.sha === baseSha && object(tip.repo).id === c.repositoryId && object(parent.repo).id === c.repositoryId,
    'held run association differs');
    held.push(run.id);
  }
  return held;
}

function finish(env: NodeJS.ProcessEnv, dir: string, claimPath: string, read: Read, readPublic: typeof readBack) {
  const summary = (s: string) => appendFileSync(env.GITHUB_STEP_SUMMARY!, s + '\n\n');
  const stage = env.STAGE;
  requireFact(stage && /^[a-z-]+$/u.test(stage), 'unknown stage');
  summary('Case Lab stage: **' + stage + '**.');
  if (!existsSync(claimPath)) {
    summary('No confirmed claim. Reconcile any recorded branch, pull request or source run before cleanup.');
    return;
  }
  const c = validateClaim(json(claimPath));
  admittedIdentity(c, env);
  requireFact(c.parentRunId === Number(env.GITHUB_RUN_ID), 'wrong controller');
  const root = env.GITHUB_WORKSPACE;
  requireFact(root, 'missing runner workspace');
  const recovery = env.COLLECTED !== 'success' ? failedMonitor(c, read) : undefined;
  const number = Number(env.REPAIR_PR_URL?.split('/').at(-1));
  const repairPullRequest = recovery ? recovery.repairPullRequest :
    positive(number) && env.REPAIR_PR_URL === prUrl(number) ? prUrl(number) : undefined;
  const links = { workflowRun: runUrl(c.parentRunId), ciRun: runUrl(c.sourceRunId), pullRequest: prUrl(c.fixturePr),
    ...(repairPullRequest ? { repairPullRequest } : {}) };
  summary(Object.values(links).join('\n\n'));
  if (stage === 'publication') {
    // The outer deadline can kill git before the publisher gets a chance to confirm its push.
    try {
      const file = '/' + c.requestId + '.json';
      requireFact(readPublic('results' + file) === readFileSync(join(dir, 'result.json'), 'utf8') &&
        readPublic('evidence' + file) === readFileSync(join(dir, 'evidence.json'), 'utf8'), 'published bytes differ');
      summary('Publication confirmed by exact readback. The workflow step failed.');
    } catch {
      summary('Publication unconfirmed. Reconcile both files on the results branch and retain the refs.');
      return;
    }
  } else if (stage !== 'published' && stage !== 'upload') {
    const status = ['failure', 'approval_required', 'timeout', 'unavailable'].find(s => s === env.NATIVE_STATUS);
    const reasons: Record<string, string> = {
      native: `native CI did not pass (${status ?? 'unconfirmed'})`,
      replay: 'could not reproduce the case file',
      proof: 'could not verify the public result',
    };
    const reason = recovery?.reason ?? reasons[stage] ?? 'stage did not complete';
    summary('Case Lab ' + reason + '.' + (repairPullRequest ? '' : ' No repair pull request confirmed.'));
    writeFileSync(join(dir, 'failure.json'), JSON.stringify({
      schemaVersion: 'sutura-case-lab-failure-v1', claim: c, stage, links, reason,
    }) + '\n');
    try { createRecord(root, dir, 'failure', c, readPublic); }
    catch { summary('Failure record not confirmed. Inspect the results branch and existing claim.'); }
  }
  if (env.COLLECTED !== 'success' || !['success', 'failure', 'not-applicable', 'approval_required'].includes(env.NATIVE_STATUS ?? '')) {
    summary('Monitor or native CI unconfirmed. Retain the refs and reconcile ' + runUrl(c.monitorRunId));
    return;
  }
  try {
    const targets: CleanupTarget[] = [];
    requireFact(!env.REPAIR_PR_URL || links.repairPullRequest, 'invalid repair link');
    if (links.repairPullRequest) {
      const repair = object(object(json(join(dir, 'receipt.json'))).publication);
      requireFact(positive(repair.prNumber) && prUrl(repair.prNumber) === links.repairPullRequest && sha(repair.headSha), 'missing repair identity');
      targets.push({ number: repair.prNumber, ref: REPAIR_BRANCH_PREFIX + c.sourceRunId, head: repair.headSha,
        base: c.fixtureBranch, baseSha: c.fixtureSha, login: env.APP_SLUG + '[bot]' });
    }
    targets.push({ number: c.fixturePr, ref: c.fixtureBranch, head: c.fixtureSha, base: 'main', baseSha: c.demoSha, login: 'github-actions[bot]' });
    const approved = targets.map(target => ({ target, held: retirement(c, target, read, summary) }));
    for (const { target, held } of approved) {
      for (const id of held) gh('api', '-X', 'DELETE', BASE + 'actions/runs/' + id);
      gh('api', '-X', 'PATCH', BASE + 'pulls/' + target.number, '-f', 'state=closed');
      const branch = 'refs/heads/' + target.ref;
      git(root, dir, ['push', '--force-with-lease=' + branch + ':' + target.head, 'origin', ':' + branch]);
    }
    summary('Recorded pull requests closed and unchanged fixture refs removed.');
  } catch {
    summary('Cleanup incomplete. Reconcile the linked pull requests and retain active or changed refs.');
    throw new Error('Case Lab cleanup incomplete');
  }
}

export async function runLiveController(command: string | undefined, env: NodeJS.ProcessEnv, read: Read = api, readPublic = readBack) {
  const dir = env.RUNNER_TEMP!, path = join(dir, 'claim.json');
  if (command === 'admit') return admit(env);
  if (command === 'terminal') {
    const claim = validateClaim(json(path));
    requireFact(claim.monitorRunId === Number(env.GITHUB_RUN_ID), 'wrong monitor');
    writeFileSync(join(dir, 'terminal.json'), JSON.stringify({ claim, outcome: env.OUTCOME, appSlug: env.APP_SLUG }) + '\n', { flag: 'wx' });
    return;
  }
  requireFact(env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_RUN_ATTEMPT === '1', 'expected original dispatch');
  if (command === 'recover-fixture') {
    requireFact(sha(env.GITHUB_SHA) && sha(env.FIXTURE_SHA), 'missing fixture commit');
    console.log(recoverFixture({ repositoryId: Number(env.GITHUB_REPOSITORY_ID), fixtureSha: env.FIXTURE_SHA,
      demoSha: env.GITHUB_SHA, fixtureBranch: `case-lab/${env.REQUEST_ID}/${env.CASE_ID}` }, api));
    return;
  }
  if (command === 'finish') return finish(env, dir, path, read, readPublic);
  const deadline = Number(env.CONTROLLER_DEADLINE) * 1000;
  if (command === 'preflight') {
    trustedWorkflow(env);
    requireFact(env.REQUEST_ID && LIVE_REQUEST_ID_PATTERN.test(env.REQUEST_ID) && isCaseLabCaseId(env.CASE_ID), 'invalid request');
    resultsHead(process.cwd(), dir, env.REQUEST_ID);
    return;
  }
  if (command === 'elect') return elect(env, dir, deadline);
  const c = validateClaim(json(path));
  admittedIdentity(c, env);
  requireFact(c.parentRunId === Number(env.GITHUB_RUN_ID), 'wrong controller');
  if (command === 'observe') return observeMonitor(c, deadline, read);
  requireFact(command === 'commit', 'unknown controller command');
  parentRun(c, api);
  createRecord(process.cwd(), dir, 'result', c, readBack);
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await runLiveController(process.argv[2], process.env);
