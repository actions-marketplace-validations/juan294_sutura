import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { acceptance } from './acceptance.js';
import { runCaseLabCli } from './cli.js';
import { monitorArtifacts, runUrl, verifyLiveRuns, verifyReceipt } from './live-evidence.js';
import { validateCaseLabResult } from './result.js';
import { loadRelease } from './replay.js';

// Public dispatch and source identities from the missing December publications.
// The elected monitor is synthetic. The original producers were dispatches.
const demoSha = 'e4cf6b6d6a58b46a3351c9e3c6d3d1523c0cfaf1';
const controllerSha = 'cbe0e33db1f8d845ff4ed7570a4e2ac7b49f6522';
const repo = 'juan294/sutura-demo';
const rows = [
  { requestId: 'cl-1797413721123-56706d0a', caseId: 'javascript-repair', parentRunId: 49765473079,
    fixturePr: 77, sourceRunId: 49765593465, sourceWorkflowId: 343900422, fixtureSha: '227a2cc85e6c7fc939e42f456c70fef7cac04347' },
  { requestId: 'cl-1797769967564-c5336c9b', caseId: 'python-repair', parentRunId: 50625615145,
    fixturePr: 79, sourceRunId: 50625702344, sourceWorkflowId: 346813543, fixtureSha: '863edd7d081bcfe356ea81ec968b19112ce1b5a3' },
];
function input(row = rows[0]!) {
  return { ...row, schemaVersion: 'sutura-case-lab-claim-v1' as const, repositoryId: 1348655312,
    demoSha, actionSha: loadRelease().actionSha, controllerSha, parentAttempt: 1, monitorRunId: 99,
    monitorAttempt: 1, sourceAttempt: 1, fixtureBranch: `case-lab/${row.requestId}/${row.caseId}` };
}
it.each(rows)('blocks $caseId when the monitor never produced its evidence', async row => {
  const dir = mkdtempSync(join(tmpdir(), 'case-lab-missing-'));
  const out: string[] = [];
  const err: string[] = [];
  try {
    writeFileSync(join(dir, 'claim.json'), JSON.stringify(input(row)));
    const exit = await runCaseLabCli(['publish-result', '--case', row.caseId, '--request-id', row.requestId, '--outcome', 'fixed',
      '--demo-sha', demoSha, '--controller-sha', controllerSha, '--workflow-run-url', `https://github.com/${repo}/actions/runs/${row.parentRunId}`,
      '--live-proof', dir], { io: { write: v => out.push(v), writeError: v => err.push(v) }, gh: async () => { throw new Error('Unexpected GitHub access'); } });
    expect(exit).not.toBe(0);
    expect(err.join('')).toMatch(/terminal|replay|proof/u);
    expect(out).toEqual([]);
  } finally { rmSync(dir, { recursive: true }); }
});

function control(headSha = '8c8694f754ea8b262ac3e442c203a9b77129da76') {
  const c = input();
  const files = [{ filename: 'src/page-count.js', status: 'modified', patch: '@@ -1 +1 @@\n-1\n+2' }];
  const receipt = {
    schemaVersion: 'sutura-publication-receipt-v1', complete: true, outcome: 'fixed', repositoryId: c.repositoryId,
    actionSha: c.actionSha, workflowBlobSha: 'b'.repeat(40), workflowId: 350194567, runId: c.monitorRunId, attempt: 1,
    source: { runId: c.sourceRunId, attempt: 1, sha: c.fixtureSha, branch: c.fixtureBranch, workflowId: c.sourceWorkflowId },
    publication: { prNumber: 78, headSha, diffDigest: createHash('sha256').update(JSON.stringify(files)).digest('hex') },
  };
  const id = { id: c.repositoryId, full_name: repo };
  const pr = { number: 78, head: { sha: headSha, repo: id, ref: 'sutura/fix-' + c.sourceRunId },
    base: { sha: c.fixtureSha, repo: id, ref: c.fixtureBranch }, user: { login: 'sutura[bot]' }, state: 'open', changed_files: 1 };
  const parent = { id: c.parentRunId, repository: id, head_repository: id, head_sha: c.demoSha, head_branch: 'main',
    event: 'workflow_dispatch', workflow_id: receipt.workflowId, run_attempt: 1, status: 'completed', conclusion: 'success',
    path: '.github/workflows/case-lab.yml', display_title: `Case Lab ${c.requestId} ${c.caseId}` };
  const monitor = { ...parent, event: 'workflow_run', id: 99, display_title: `Case Lab monitor ${c.sourceRunId}` };
  const source = { ...parent, id: c.sourceRunId, workflow_id: c.sourceWorkflowId, head_sha: c.fixtureSha, conclusion: 'failure',
    path: '.github/workflows/ci.yml', head_branch: c.fixtureBranch };
  const native = { ...parent, id: 101, workflow_id: c.sourceWorkflowId, head_branch: pr.head.ref, event: 'pull_request', path: source.path, head_sha: headSha, pull_requests: [pr] };
  const steps = [{ name: 'Run pnpm run test', conclusion: 'success' }];
  const artifacts = [`case-lab-terminal-${c.parentRunId}-${c.sourceRunId}`, `sutura-replay-${c.sourceRunId}.json`,
    `sutura-case-file-${c.sourceRunId}.html`, 'sutura-publication-v1-99-1']
    .map((name, i) => ({ id: i + 1, name, size_in_bytes: 4096, workflow_run: { id: 99 }, expired: false }));
  const api = async (path: string) => {
    if (path === 'actions/runs/99/artifacts?per_page=100') return { total_count: artifacts.length, artifacts };
    for (const run of [parent, monitor, source, native]) if (path === `actions/runs/${run.id}/attempts/1`) return run;
    if (path === 'actions/runs/101/attempts/1/jobs?per_page=100') return {
      total_count: 1, jobs: [{ name: 'test', conclusion: 'success', status: 'completed', steps }] };
    if (path === `contents/${parent.path}?ref=${c.demoSha}`) return { sha: receipt.workflowBlobSha };
    if (path === 'actions/workflows/ci.yml') return { id: c.sourceWorkflowId, path: '.github/workflows/ci.yml' };
    if (path.startsWith('contents/.github/workflows/ci.yml?ref=')) return { sha: 'e'.repeat(40) };
    if (path === 'pulls/78') return pr;
    if (path === 'pulls/78/files?per_page=100&page=1') return files;
    if (path === 'commits/' + headSha) return { sha: headSha, parents: [{ sha: c.fixtureSha }] };
    throw new Error('Unexpected read ' + path);
  };
  return { c, receipt, artifacts, api, monitor, steps, files, pr };
}
it('binds every receipt field and repeats the PR read after checking the exact diff', async () => {
  const { c, receipt, api, files, pr, monitor } = control();
  const check = (v: unknown) => verifyReceipt(api, c, v, 'sutura');
  await expect(check(receipt)).resolves.toMatchObject({ pr: 78, paths: ['src/page-count.js'] });
  for (const field of Object.keys(receipt)) await expect(check({ ...receipt, [field]: null })).rejects.toThrow();
  for (const part of ['source', 'publication'] as const) {
    for (const key of Object.keys(receipt[part])) await expect(check({ ...receipt, [part]: { ...receipt[part], [key]: null } })).rejects.toThrow();
  }
  monitor.event = 'workflow_dispatch';
  await expect(check(receipt)).rejects.toThrow(/Monitor attempt/);
  monitor.event = 'workflow_run';
  let reads = 0;
  await expect(verifyReceipt(async path => {
    if (path === 'pulls/78' && ++reads === 2) pr.base.sha = 'e'.repeat(40);
    return api(path);
  }, c, receipt, 'sutura')).rejects.toThrow(/PR moved/);
  pr.base.sha = c.fixtureSha;
  files[0]!.patch += 'x';
  await expect(check(receipt)).rejects.toThrow(/Diff/);
});
it('waits for artifact visibility, rejects duplicate or foreign artifacts and stops on missing upload', async () => {
  const { api, c, artifacts } = control();
  const absent = () => Promise.resolve({ total_count: 0, artifacts: [] });
  let calls = 0;
  const noWait = async () => {};
  const values = await monitorArtifacts(c, path => ++calls === 2 ? api(path) : absent(), noWait);
  expect(values.replay.id).toBe(2);
  await expect(monitorArtifacts(c, absent, noWait)).rejects.toThrow(/missing/);
  artifacts.push(artifacts[1]!);
  await expect(monitorArtifacts(c, api, noWait)).rejects.toThrow(/duplicate/);
  artifacts.pop();
  artifacts[1]!.workflow_run.id = c.parentRunId;
  await expect(monitorArtifacts(c, api, noWait)).rejects.toThrow(/Invalid/);
});

it.runIf(process.env.CASE_LAB_REPLAY_CONTROL)('rechecks the corrected December recording through publication and the signed-out reader', async () => {
  const { c, receipt, api, steps } = control();
  const dir = mkdtempSync(join(tmpdir(), 'sutura-replay-control-'));
  const check = `https://github.com/${repo}/runs/15`;
  const terminal = { claim: c, outcome: 'fixed', appSlug: 'sutura' };
  const evidence = { schemaVersion: 'sutura-native-ci-v1', sourceRunId: String(c.sourceRunId), fixtureSha: c.fixtureSha,
    checkUrl: check, commentUrl: '', native: { status: 'success', runId: 101, runAttempt: 1, headSha: receipt.publication.headSha,
      workflow: '.github/workflows/ci.yml', event: 'pull_request', conclusion: 'success' } };
  const fixture = process.env.CASE_LAB_REPLAY_CONTROL!;
  const args = ['publish-result', '--live-proof', dir, '--case', c.caseId, '--request-id', c.requestId, '--outcome', 'fixed',
    '--controller-sha', c.controllerSha, '--demo-sha', c.demoSha, '--workflow-run-url', runUrl(c.parentRunId),
    '--ci-run-url', runUrl(c.sourceRunId), '--pull-request-url', `https://github.com/${repo}/pull/77`, '--check-url', check,
    '--repair-pull-request-url', `https://github.com/${repo}/pull/78`, '--repair-paths', 'src/page-count.js',
    '--case-file-artifact-url', runUrl(99) + '/artifacts/3', '--replay-artifact-url', runUrl(99) + '/artifacts/2',
    '--case-file', join(fixture, 'case.json'), '--replay', join(fixture, 'node.json')];
  const out: string[] = [], err: string[] = [];
  const invoke = (read = api) => runCaseLabCli(args, { gh: async a => JSON.stringify(await read(a[1]!.slice(('repos/' + repo + '/').length))),
    io: { write: v => out.push(v), writeError: v => err.push(v) } });
  try {
    for (const [name, obj] of Object.entries({ claim: c, receipt, terminal, 'native-ci': evidence })) {
      writeFileSync(join(dir, name + '.json'), JSON.stringify(obj));
    }
    const moved = control('f'.repeat(40));
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(moved.receipt));
    writeFileSync(join(dir, 'native-ci.json'), JSON.stringify({ ...evidence, native: { ...evidence.native, headSha: moved.pr.head.sha } }));
    expect(await invoke(moved.api)).not.toBe(0);
    expect(err.join('')).toContain('Recorded repair');
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify(receipt));
    writeFileSync(join(dir, 'native-ci.json'), JSON.stringify(evidence));
    steps[0]!.conclusion = 'skipped';
    expect(await invoke()).not.toBe(0);
    expect(err.join('')).toContain('Required test');
    steps[0]!.conclusion = 'success';
    const code = await invoke();
    expect(code, err.join('')).toEqual(0);
    const result = validateCaseLabResult(JSON.parse(out.join('')));
    const proof = JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8'));
    await verifyLiveRuns(result, proof, api);
    const signedOut = async (stored: unknown) => {
      const report = await acceptance('https://example.test/', {
        checkLinks: false, proof: { caseId: c.caseId, release: result.release, controllerSha }, liveResultId: c.requestId,
        fetch: async url => {
          const u = String(url);
          if (u.endsWith(`/results/${c.requestId}.json`)) return Response.json(result);
          if (u === result.links.evidence) return Response.json(proof);
          if (u.endsWith(`/requests/${c.requestId}.json`)) return Response.json(stored);
          if (u === result.links.workflowRun) return new Response(null);
          if (u.startsWith('https://api.github.com/')) return Response.json(await api(u.split(repo + '/')[1]!));
          return new Response(null, { status: 404 });
        },
      });
      return report.checks.find(test => test.name === 'live-result-' + c.requestId);
    };
    expect(await signedOut(c)).toMatchObject({ passed: true });
    expect(await signedOut({ ...c, fixturePr: 85 })).toMatchObject({ passed: false, detail: 'Public ownership record differs' });
    const capture = (bytes: string) => runCaseLabCli(['capture-replay', '--request-id', c.requestId, '--out', dir], {
      io: { write: v => out.push(v), writeError: v => err.push(v) },
      fetch: async url => Response.json(String(url) === result.links.evidence ? proof : result),
      gh: async a => {
        expect(a.slice(0, 3)).toEqual(['run', 'download', '99']);
        writeFileSync(join(a.at(-1)!, 'replay.json'), bytes);
        return '';
      },
    });
    const original = readFileSync(join(fixture, 'node.json'), 'utf8');
    expect(await capture(original + ' ')).not.toBe(0);
    expect(err.join('')).toContain('Replay bytes differ');
    const captured = await capture(original);
    expect(captured, err.join('')).toBe(0);
    steps[0]!.conclusion = 'skipped';
    await expect(verifyLiveRuns(result, proof, api)).rejects.toThrow(/test/);
    await expect(verifyLiveRuns(result, { ...proof, outcome: 'gave-up' }, api)).rejects.toThrow();
    evidence.native.status = 'pending';
    writeFileSync(join(dir, 'native-ci.json'), JSON.stringify(evidence));
    expect(await invoke()).not.toBe(0);
    expect(err.join('')).toContain('Native repair CI is unverified');
  } finally { rmSync(dir, { recursive: true }); }
}, 60_000);

it('waits for a delayed receipt on a fixed monitor and rejects a missing upload', async () => {
  const { c, api, artifacts } = control();
  const partial = { total_count: 3, artifacts: artifacts.slice(0, -1) };
  let n = 0;
  const items = await monitorArtifacts(c, async path => ++n === 2 ? api(path) : partial, async () => {}, true);
  expect(items.receipt?.id).toBe(4);
  await expect(monitorArtifacts(c, async () => partial, async () => {}, true)).rejects.toThrow();
});

it.runIf(process.env.CASE_LAB_HISTORY)('distinguishes a reachable December refusal from fresh verified success', async () => {
  const id = 'cl-1796818662035-fa860f22';
  const original = readFileSync(join(process.env.CASE_LAB_HISTORY!, id + '.json'), 'utf8');
  const result = validateCaseLabResult(JSON.parse(original));
  expect(result.outcome).toBe('refused');
  for (const strict of [false, true]) {
    const output: string[] = [];
    await runCaseLabCli(['acceptance', '--base-url', 'https://example.test/', '--offline', '--live-result', id,
      ...(strict ? ['--require-live-proof', '--case', result.caseId, '--controller-sha', controllerSha] : [])], {
      io: { write: v => output.push(v), writeError: () => {} },
      fetch: async url => {
        if (String(url).endsWith('/results/' + id + '.json')) return new Response(original);
        return new Response(null, { status: String(url) === result.links.workflowRun ? 200 : 404 });
      },
    });
    expect(JSON.parse(output.join('')).checks).toContainEqual({ name: 'live-result-' + id, passed: !strict,
      detail: expect.stringContaining(strict ? 'Observed python-repair refused' : 'live python-repair refused') });
  }
});
