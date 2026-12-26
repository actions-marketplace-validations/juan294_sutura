import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { caseLabEnvironment, createCaseLabHandler } from './dispatcher.js';
import { createGitHubDispatchClient } from './github.js';
import { CASE_LAB_CASES } from './cases.js';
import {
  createRecord, electMonitor, failedMonitor, recoverFixture, retirement, runLiveController, validateClaim, verifyAdmission, waitForClaim, type LiveClaim,
} from './live-controller.js';

const claim: LiveClaim = {
  schemaVersion: 'sutura-case-lab-claim-v1', requestId: 'cl-1797769967564-c5336c9b', caseId: 'python-repair',
  repositoryId: 7, demoSha: 'a'.repeat(40), fixtureSha: 'b'.repeat(40), actionSha: 'c'.repeat(40), controllerSha: 'd'.repeat(40),
  fixtureBranch: 'case-lab/cl-1797769967564-c5336c9b/python-repair', fixturePr: 79,
  parentRunId: 50625615145, parentAttempt: 1, sourceRunId: 50625702344, sourceAttempt: 1, sourceWorkflowId: 12,
  monitorRunId: 50625702345, monitorAttempt: 1,
};
const repo = { id: claim.repositoryId, full_name: 'juan294/sutura-demo' };

function fixture(c = claim) {
  const python = c.caseId === 'python-repair';
  const file = python ? 'matrix-fixture-ci.yml' : 'ci.yml';
  const parent = {
    id: c.parentRunId, event: 'workflow_dispatch', display_title: `Case Lab ${c.requestId} ${c.caseId}`, status: 'in_progress',
    repository: repo, head_repository: repo, path: '.github/workflows/case-lab.yml', head_sha: c.demoSha,
    head_branch: 'main', workflow_id: 8, run_attempt: 1,
  };
  const monitor = { ...parent, event: 'workflow_run', id: c.monitorRunId, display_title: `Case Lab monitor ${c.sourceRunId}` };
  const source = { ...parent, id: c.sourceRunId, path: '.github/workflows/' + file, workflow_id: c.sourceWorkflowId,
    display_title: python ? 'Matrix fixture CI python-repair' : 'CI', head_sha: c.fixtureSha, head_branch: c.fixtureBranch,
    status: 'completed', conclusion: 'failure' };
  const steps = [
    { name: 'Run actions/checkout@v7', conclusion: 'success' },
    ...(python ? [{ name: 'Validate committed case identity', conclusion: 'success' }] :
      ['Run pnpm install --frozen-lockfile', 'Run pnpm run typecheck', 'Run pnpm run lint'].map(name => ({ name, conclusion: 'success' }))),
    { name: python ? 'Run Python fixture' : 'Run pnpm run test', conclusion: 'failure' },
  ];
  const pr = { number: c.fixturePr, state: 'open', user: { login: 'github-actions[bot]', type: 'Bot' },
    head: { ref: c.fixtureBranch, sha: c.fixtureSha, repo }, base: { ref: 'main', sha: c.demoSha, repo } };
  const api = (path: string): unknown => {
    if (path === 'actions/runs/' + parent.id) return parent;
    if (path === 'actions/runs/' + monitor.id) return monitor;
    if (path === 'actions/runs/' + source.id) return source;
    if (path === `actions/runs/${source.id}/attempts/1/jobs?per_page=100`) return {
      total_count: 1, jobs: [{ name: 'test', status: 'completed', conclusion: 'failure', steps }],
    };
    if (path === 'actions/workflows/' + file) return { id: c.sourceWorkflowId, path: source.path };
    if (path === 'git/ref/heads/main') return { object: { sha: c.demoSha } };
    if (path === 'git/ref/heads/' + c.fixtureBranch) return { object: { sha: c.fixtureSha } };
    if (path === 'pulls/' + c.fixturePr) return pr;
    if (path === 'commits/' + c.fixtureSha) return { sha: c.fixtureSha, parents: [{ sha: c.demoSha }] };
    if (path === `contents/.matrix-case.json?ref=${c.fixtureSha}`) {
      return { encoding: 'base64', content: Buffer.from(JSON.stringify({ caseId: c.caseId, fixtureId: 'python-repair-missing-await' })).toString('base64') };
    }
    if (path.startsWith('contents/' + source.path + '?ref=')) return { type: 'file', sha: 'f'.repeat(40) };
    throw new Error('Unexpected read ' + path);
  };
  return { api, source, monitor, parent, steps, pr };
}

describe('Case Lab monitor admission', () => {
  it('resolves a lost PR reply only from one exact bot-owned fixture without resubmitting', () => {
    const { pr } = fixture();
    const recover = (rows: unknown[]) => recoverFixture(claim, () => rows);
    expect(recover([pr])).toBe('https://github.com/juan294/sutura-demo/pull/79');
    expect(() => recover([])).toThrow();
    expect(() => recover([pr, pr])).toThrow();
    expect(() => recover([{ ...pr, user: { type: 'User', login: 'other' } }])).toThrow();
    expect(() => recover([{ ...pr, head: { ...pr.head, sha: claim.demoSha } }])).toThrow();
  });

  it.each(CASE_LAB_CASES)('requires the real failed $id test after successful setup', item => {
    const current = { ...claim, caseId: item.id, fixtureBranch: `case-lab/${claim.requestId}/${item.id}` };
    const f = fixture(current);
    expect(() => verifyAdmission(current, f.source, f.api)).not.toThrow();
    f.steps[1]!.conclusion = 'failure';
    expect(() => verifyAdmission(current, f.source, f.api)).toThrow();
    f.steps[1]!.conclusion = 'success';
    f.steps.at(-1)!.conclusion = 'cancelled';
    expect(() => verifyAdmission(current, f.source, f.api)).toThrow();
  });

  it('refuses mismatched public identity, partial data and unreviewed fields', () => {
    expect(validateClaim(claim)).toEqual(claim);
    for (const change of [{ parentAttempt: 2 }, { sourceAttempt: 2 }, { monitorAttempt: 2 }, { requestId: 'bad' },
      { caseId: 'javascript-repair' }, { fixtureBranch: 'case-lab/other' }, { repositoryId: 0 }, { sourceRunId: '1' },
      { workflow: 'x' }, { fixturePr: undefined }, { actionSha: 'main' }]) {
      expect(() => validateClaim({ ...claim, ...change })).toThrow();
    }
  });

  it('rejects canceled parents, changed refs, reruns, copied events and foreign pull requests', () => {
    for (const change of [
      (f: ReturnType<typeof fixture>) => { f.parent.status = 'completed'; },
      (f: ReturnType<typeof fixture>) => { f.monitor.run_attempt = 2; },
      (f: ReturnType<typeof fixture>) => { f.source.run_attempt = 2; },
      (f: ReturnType<typeof fixture>) => { f.source.event = 'pull_request'; },
      (f: ReturnType<typeof fixture>) => { f.source.head_sha = claim.demoSha; },
      (f: ReturnType<typeof fixture>) => { f.pr.head.repo = { ...repo, id: 100 }; },
      (f: ReturnType<typeof fixture>) => { f.pr.state = 'closed'; },
    ]) {
      const f = fixture();
      const event = structuredClone(f.source);
      change(f);
      expect(() => verifyAdmission(claim, event, f.api)).toThrow();
    }
    const f = fixture();
    expect(() => verifyAdmission(claim, { ...f.source, id: 1 }, f.api)).toThrow();
  });

  it('selects one monitor and refuses a collision rather than picking the newest run', () => {
    const { monitor } = fixture();
    const elect = (rows: unknown[]) => electMonitor({ total_count: rows.length, workflow_runs: rows }, claim.sourceRunId, claim.demoSha, repo.id);
    expect(elect([])).toBeUndefined();
    expect(elect([monitor])).toBe(claim.monitorRunId);
    expect(() => elect([monitor, { ...monitor, id: monitor.id + 1 }])).toThrow();
    expect(() => elect([{ ...monitor, run_attempt: 2 }])).toThrow();
    const queued: number[] = [];
    expect(electMonitor({ total_count: 1, workflow_runs: [{ ...monitor, status: 'queued' }] },
      claim.sourceRunId, claim.demoSha, repo.id, id => queued.push(id))).toBeUndefined();
    expect(queued).toEqual([claim.monitorRunId]);
  });

  it('only admits the elected attempt even when two first attempts run sequentially after a fast failure', async () => {
    let calls = 0;
    const pauses: number[] = [];
    const read = () => ++calls < 3 ? undefined : claim;
    const pause = async (ms: number) => { pauses.push(ms); };
    const now = () => pauses.reduce((sum, ms) => sum + ms, 0);
    expect(await waitForClaim(claim.monitorRunId, read, now, pause)).toEqual(claim);
    expect(pauses).toEqual([5000, 5000]);
    await expect(waitForClaim(claim.monitorRunId + 1, read, now, pause)).rejects.toThrow();
    await expect(waitForClaim(claim.monitorRunId, () => undefined, now, pause)).rejects.toThrow();
    expect(now()).toBe(130_000);
    let time = 0;
    await expect(waitForClaim(claim.monitorRunId, () => { time += 1500; }, () => time, async ms => { time += ms; })).rejects.toThrow();
    expect(time).toBe(120_000);
  });
});

it('admits one monitor and one atomic publication in real Git after two stale dispatches lose their replies', async () => {
  const { requestId, caseId } = claim;
  const sent: string[] = [];
  const env = caseLabEnvironment({ CASE_LAB_ENABLED: 'true', CASE_LAB_GITHUB_TOKEN: 'local' },
    { version: '0.5.3', actionSha: claim.actionSha });
  const start = () => createCaseLabHandler(env, {
    now: () => new Date(Number(requestId.slice(3, 16))),
    github: createGitHubDispatchClient({ repository: repo.full_name, token: env.token, fetch: async (_url, init) => {
      if (init.method === 'GET') return Response.json({ total_count: 0, workflow_runs: [] });
      sent.push(JSON.parse(String(init.body)).inputs['request-id']);
      throw Error('lost reply');
    } }),
  })({ method: 'POST', path: '/api/dispatch', contentType: 'application/json', body: JSON.stringify({ requestId, caseId }) });
  const replies = await Promise.all([start(), start()]);
  expect(sent).toEqual([requestId, requestId]);
  for (const reply of replies) expect(reply.body).toMatchObject({ state: 'unknown', requestId });
  const root = mkdtempSync(join(tmpdir(), 'sutura-claim-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Case Lab');
    git('config', 'user.email', 'test@example.invalid');
    git('commit', '--allow-empty', '-qm', 'base');
    git('branch', 'case-lab-results');
    git('remote', 'add', 'origin', root);
    const original = git('rev-parse', 'HEAD');
    // Break only the submission transport. The injected API answers for the two possible remote states.
    git('remote', 'set-url', '--push', 'origin', join(root, 'absent.git'));
    const bytes = JSON.stringify(claim);
    expect(() => createRecord(root, root, 'claim', claim, () => bytes)).toThrow(/push unconfirmed/u);
    const readbacks: string[] = [];
    createRecord(root, root, 'claim', claim, path => { readbacks.push(path); return bytes + '\n'; });
    expect(readbacks).toEqual(['requests/' + claim.requestId + '.json']);
    git('remote', 'set-url', '--push', 'origin', root);
    const record = (kind: 'claim' | 'result' | 'failure') => createRecord(root, root, kind, claim, () => { throw Error('unexpected readback'); });
    record('claim');
    expect(() => record('claim')).toThrow();
    expect(() => createRecord(root, root, 'claim', { ...claim, caseId: 'javascript-repair', fixtureBranch: `case-lab/${claim.requestId}/javascript-repair` }, () => '')).toThrow();
    const path = (prefix: string) => `case-lab-results:${prefix}/${claim.requestId}.json`;
    const stored = () => JSON.parse(git('show', path('requests')));
    expect(stored()).toEqual(claim);
    const first = fixture();
    let admissions = 0;
    async function admit(id: number) {
      const bound = await waitForClaim(id, stored);
      verifyAdmission(bound, first.source, first.api);
      admissions++;
    }
    await admit(claim.monitorRunId);
    first.parent.status = 'completed';
    const later = { ...claim, parentRunId: claim.parentRunId + 1, monitorRunId: claim.monitorRunId + 1 };
    expect(() => createRecord(root, root, 'claim', later, () => '')).toThrow(/already claimed/);
    await expect(admit(later.monitorRunId)).rejects.toThrow(/another monitor/);
    await expect(admit(claim.monitorRunId)).rejects.toThrow(/controller inactive/);
    expect(admissions).toBe(1);
    writeFileSync(join(root, 'result.json'), '{"result":"ok"}\n');
    writeFileSync(join(root, 'evidence.json'), '{"evidence":"ok"}\n');
    record('result');
    expect(git('show', path('results'))).toBe('{"result":"ok"}');
    expect(git('show', path('evidence'))).toBe('{"evidence":"ok"}');
    expect(git('rev-list', '--count', 'main..case-lab-results')).toBe('2');
    expect(() => record('failure')).toThrow();
    expect(git('rev-parse', 'HEAD')).toBe(original);
    expect(git('diff', '--cached')).toBe('');
  } finally { rmSync(root, { force: true, recursive: true }); }
}, 30_000);

function monitorFailure() {
  const { monitor } = fixture();
  const head = 'f'.repeat(40);
  const marker = Buffer.from(String(claim.sourceRunId)).toString('base64url');
  const check = { app: { id: 8, slug: 'sutura' }, head_sha: claim.fixtureSha, external_id: `sutura:${repo.full_name}:workflow-run:${claim.sourceRunId}` };
  const pr = { number: 80, state: 'open', body: `<!-- sutura-run:${marker} -->\nReport`, user: { type: 'Bot', login: 'sutura[bot]' },
    head: { ref: 'sutura/fix-' + claim.sourceRunId, repo, sha: head }, base: { ref: claim.fixtureBranch, repo, sha: claim.fixtureSha } };
  const commit = { sha: head, parents: [{ sha: claim.fixtureSha }] };
  const read = (path: string) => {
    if (path === 'actions/runs/' + monitor.id) return { ...monitor, status: 'completed', conclusion: 'failure' };
    if (path === `commits/${claim.fixtureSha}/check-runs?per_page=100`) return { total_count: 1, check_runs: [check] };
    if (path.startsWith('pulls?')) return [pr];
    if (path === 'commits/' + head) return commit;
    if (path === 'git/ref/heads/' + pr.head.ref) return { object: { sha: head } };
    throw Error('unexpected API call');
  };
  return { check, pr, commit, read };
}

it('retains active runs and any uncertain held association before touching an owned PR or branch', () => {
  const { api, pr } = fixture();
  const held = { id: 1, head_sha: claim.fixtureSha, head_branch: claim.fixtureBranch, repository: repo, head_repository: repo,
    event: 'pull_request', status: 'completed', conclusion: 'action_required', pull_requests: [{ number: pr.number, head: pr.head, base: pr.base }] };
  const target = { number: pr.number, ref: claim.fixtureBranch, head: claim.fixtureSha, base: 'main', baseSha: claim.demoSha, login: pr.user.login };
  const check = (runs: unknown[], count = runs.length) => retirement(claim, target, path => {
    if (path === 'actions/runs?head_sha=' + claim.fixtureSha + '&per_page=100') return { total_count: count, workflow_runs: runs };
    return api(path);
  });
  expect(check([held, { ...held, id: 2, status: 'action_required', conclusion: null }])).toEqual([1, 2]);
  expect(check([{ ...held, event: 'workflow_dispatch', conclusion: 'failure', pull_requests: [] }])).toEqual([]);
  expect(() => check([], 2)).toThrow();
  for (const change of [
    { status: 'queued', conclusion: null }, { status: 'in_progress', conclusion: null },
    { pull_requests: [] }, { head_repository: { ...repo, id: 5 } }, { head_branch: 'different' },
    { pull_requests: [{ ...held.pull_requests[0], number: 44 }] },
    { pull_requests: [{ ...held.pull_requests[0], head: { ...pr.head, ref: 'fork' } }] },
    { pull_requests: [{ ...held.pull_requests[0], base: { ...pr.base, ref: 'other' } }] },
    { pull_requests: [{ ...held.pull_requests[0], head: { ...pr.head, sha: claim.demoSha } }] },
  ]) expect(() => check([held, { ...held, ...change, id: 2 }])).toThrow();
  pr.head.sha = claim.demoSha;
  expect(() => check([held])).toThrow();
});

it('confirms no repair on monitor failure if any independent proof is missing', () => {
  const f = monitorFailure();
  expect(failedMonitor(claim, f.read).repairPullRequest).toBe('https://github.com/juan294/sutura-demo/pull/80');
  for (const change of [
    ({ check }: typeof f) => { check.external_id = 'unrelated'; },
    ({ check }: typeof f) => { check.app.slug = 'different'; },
    ({ pr }: typeof f) => { pr.body = 'other'; },
    ({ pr }: typeof f) => { pr.base.ref = 'main'; },
    ({ pr }: typeof f) => { pr.head.ref = 'other'; },
    ({ pr }: typeof f) => { pr.head.sha = claim.fixtureSha; },
    ({ commit }: typeof f) => { commit.parents.push({ sha: claim.demoSha }); },
  ]) {
    const invalid = monitorFailure();
    change(invalid);
    expect(failedMonitor(claim, invalid.read).repairPullRequest).toBeUndefined();
  }
  expect(failedMonitor(claim, () => { throw Error('offline'); }).repairPullRequest).toBeUndefined();
  for (const checks of [{ total_count: 2, check_runs: [f.check, f.check] }, { total_count: 2, check_runs: [f.check] }]) {
    expect(failedMonitor(claim, path => path.includes('check-runs') ? checks : f.read(path))).toEqual({ reason: 'monitor failed' });
  }
});

it.each(['native', 'monitor', 'unconfirmed', 'replay', 'proof', 'publication', 'published-after-timeout'])('writes safe %s failure evidence, retains refs and refuses a rerun', async scenario => {
  const stage = scenario === 'unconfirmed' ? 'monitor' : scenario === 'published-after-timeout' ? 'publication' : scenario;
  const root = mkdtempSync(join(tmpdir(), 'sutura-failed-claim-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const summary = join(root, 'summary');
  const env = {
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ATTEMPT: '1', GITHUB_RUN_ID: String(claim.parentRunId),
    GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: root, GITHUB_WORKSPACE: root, STAGE: stage,
    GITHUB_REPOSITORY_ID: String(claim.repositoryId), GITHUB_SHA: claim.demoSha, SUTURA_CONTROLLER_SHA: claim.controllerSha,
    SUTURA_ACTION_SHA: claim.actionSha, GH_TOKEN: 'test-secret', CONTROLLER_DEADLINE: String(Date.now() / 1000 + 5),
    ...(stage !== 'monitor' ? { COLLECTED: 'success', NATIVE_STATUS: 'timeout', REPAIR_PR_URL: 'https://github.com/juan294/sutura-demo/pull/80' }
      : { COLLECTED: 'skipped' }),
  };
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Case Lab');
    git('config', 'user.email', 'test@example.invalid');
    git('commit', '--allow-empty', '-qm', 'base');
    git('branch', 'case-lab-results');
    git('branch', claim.fixtureBranch);
    git('remote', 'add', 'origin', root);
    createRecord(root, root, 'claim', claim, () => { throw Error('unexpected readback'); });
    writeFileSync(join(root, 'claim.json'), JSON.stringify(claim));
    await expect(runLiveController('finish', { ...env, GITHUB_RUN_ATTEMPT: '2' })).rejects.toThrow();
    expect(existsSync(summary)).toBe(false);
    const f = monitorFailure();
    if (scenario === 'unconfirmed') f.pr.body = 'unrelated';
    if (stage === 'monitor') await expect(runLiveController('observe', env, f.read)).rejects.toThrow(/monitor failed/u);
    if (stage === 'publication') {
      writeFileSync(join(root, 'result.json'), 'result bytes');
      writeFileSync(join(root, 'evidence.json'), 'proof bytes');
      const confirmed = scenario === 'published-after-timeout';
      await runLiveController('finish', env, f.read, path => path.startsWith('results/') ? 'result bytes' : confirmed ? 'proof bytes' : 'other');
      expect(readFileSync(summary, 'utf8')).toContain(confirmed ? 'Publication confirmed by exact readback' : 'Publication unconfirmed');
      expect(git('ls-tree', '-r', '--name-only', 'case-lab-results')).toBe('requests/' + claim.requestId + '.json');
      return;
    }
    await runLiveController('finish', env, f.read);
    const paths = git('ls-tree', '-r', '--name-only', 'case-lab-results').split('\n');
    expect(paths).toEqual(['evidence/' + claim.requestId + '.json', 'requests/' + claim.requestId + '.json']);
    const bytes = git('show', 'case-lab-results:' + paths[0]);
    const result = JSON.parse(bytes);
    expect(result).toMatchObject({ claim, stage });
    if (stage === 'monitor') {
      expect(readFileSync(summary, 'utf8')).toContain('monitor failed');
      expect(result.reason).toBe('monitor failed');
    }
    const reasons: Record<string, string> = { native: 'native CI did not pass (timeout)',
      replay: 'could not reproduce the case file', proof: 'could not verify the public result' };
    if (reasons[stage]) {
      expect(result.reason).toBe(reasons[stage]);
      expect(readFileSync(summary, 'utf8')).toContain(reasons[stage]);
    }
    if (scenario === 'unconfirmed') {
      expect(result.links.repairPullRequest).toBeUndefined();
      expect(readFileSync(summary, 'utf8')).toContain('No repair pull request confirmed');
    } else expect(result.links.repairPullRequest).toBe('https://github.com/juan294/sutura-demo/pull/80');
    expect(bytes).not.toContain(env.GH_TOKEN);
    expect(readFileSync(summary, 'utf8')).toContain('Retain the refs');
    expect(git('rev-parse', claim.fixtureBranch)).toBe(git('rev-parse', 'main'));
    expect(() => createRecord(root, root, 'result', claim, () => '')).toThrow(/already claimed or published/u);
  } finally { rmSync(root, { force: true, recursive: true }); }
}, 30_000);
