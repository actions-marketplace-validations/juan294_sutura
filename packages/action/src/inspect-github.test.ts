import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectAction, inspectionFetch } from './inspect-github.js';
describe('bounded inspection transport', () => {
  it('preserves read responses and adds a deterministic timeout signal', async () => {
    const fetcher = vi.fn(async () => new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }));
    const response = await inspectionFetch(fetcher)('https://api.github.com/repos/owner/repo');
    expect(await response.json()).toEqual({ ok: true });
    expect(fetcher).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });
  it('cancels oversized response streams and refuses further unbounded reads', async () => {
    const cancel = vi.fn();
    const fetcher = vi.fn(async () => new Response(new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(4_194_305)); }, cancel })));
    await expect(inspectionFetch(fetcher)('https://api.github.com/log')).rejects.toThrow('byte limit');
    expect(cancel).toHaveBeenCalledOnce();
  });
  it('bounds total requests, including pagination', async () => {
    const fetcher = vi.fn(async () => new Response('{}')), fetch = inspectionFetch(fetcher);
    for (let count = 0; count < 80; count += 1) await fetch('https://api.github.com/page');
    await expect(fetch('https://api.github.com/page')).rejects.toThrow('request limit');
    expect(fetcher).toHaveBeenCalledTimes(80);
  });
});

const SHA = 'a'.repeat(40);
const RUN = '/actions/runs/7';
const WORKFLOW = '.github/workflows/ci.yml';
const inputs = { mode: 'inspect' as const, runId: '7', githubToken: 'read-only', environment: {}, triageN: 0, requireFixed: false, captureReplay: false };
const context = { owner: 'owner', repo: 'repo', environment: { GITHUB_ACTION_REF: 'b'.repeat(40) } };

afterEach(() => { vi.unstubAllGlobals(); });

// Exercise Octokit, including pagination and the inspection request limit, at the HTTP boundary.
function inspectionFixture(failures = 1, metadata = 2) {
  const calls: string[] = [];
  const run = { id: 7, run_attempt: 1, head_sha: SHA, head_branch: 'main', repository: { id: 1, full_name: 'owner/repo' },
    workflow_id: 9, path: WORKFLOW, event: 'push', conclusion: 'failure', pull_requests: [] as { number: number }[] };
  const jobs = Array.from({ length: failures }, (_, i) => ({
    id: 3 + i, run_id: 7, run_attempt: 1, head_sha: SHA, name: `unit${i}`, conclusion: 'failure',
    steps: [{ number: 2, name: 'Test', conclusion: 'failure', started_at: '2026-10-25T10:00:00Z', completed_at: '2026-10-25T10:00:10Z' }],
  }));
  const files: Record<string, string> = {
    [WORKFLOW]: 'name: CI\non: [push]\njobs:\n' + jobs.map(job => `  ${job.name}:\n    steps: [{ run: pnpm test }]\n`).join(''),
    'package.json': '{"engines":{"node":">=22"},"scripts":{"test":"vitest run"}}',
    'pnpm-lock.yaml': 'lockfileVersion: "9.0"\nimporters: { .: {} }\n',
  };
  for (let i = 2; i < metadata; i++) files[`packages/p${i}/package.json`] = '{}';
  const tree = Object.entries(files).map(([path, value]) => ({ path, size: Buffer.byteLength(value), type: 'blob', mode: '100644' }));
  const fixture = {
    calls, run, final: {}, branchTip: SHA, inventory: { total_count: failures, jobs },
    source: { truncated: false, tree }, interrupt: false,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname).replace(/^\/repos\/owner\/repo/u, '');
    calls.push(path);
    if (init?.method !== 'GET') throw new Error('Inspection attempted a write');
    if (path === RUN) return Response.json(calls.includes('/contents/pnpm-lock.yaml') ? { ...run, ...fixture.final } : run);
    if (path === '/git/ref/heads/main') return Response.json({ object: { sha: fixture.branchTip } });
    if (path === `${RUN}/jobs`) {
      expect(url.searchParams.get('filter')).toBe('latest');
      expect(url.searchParams.get('per_page')).toBe('100');
      return Response.json(fixture.inventory);
    }
    if (path.startsWith('/actions/jobs/')) return new Response('2026-10-25T10:00:00Z ##[group]Run pnpm test\n2026-10-25T10:00:01Z FAIL src/value.test.ts > adds\n2026-10-25T10:00:02Z AssertionError: expected 1 to be 2');
    if (path === `/git/trees/${SHA}`) return Response.json(fixture.source);
    if (path.startsWith('/contents/')) {
      expect(url.searchParams.get('ref')).toBe(SHA);
      const file = path.slice('/contents/'.length);
      if (fixture.interrupt && file === 'pnpm-lock.yaml') {
        return new Response(new ReadableStream({ pull(controller) { controller.error(new Error('metadata stream interrupted')); } }));
      }
      const bytes = Buffer.from(files[file]!);
      return Response.json({ type: 'file', encoding: 'base64', content: bytes.toString('base64'), size: bytes.length });
    }
    if (path === '/pulls/8') return Response.json({ number: 8, head: { sha: SHA, ref: 'main', repo: { full_name: 'fork/repo' } }, base: { sha: SHA, ref: 'main' } });
    if (path === `/commits/${SHA}/pulls`) {
      if (url.searchParams.get('page') === '2') return Response.json([{ number: 9 }]);
      url.searchParams.set('page', '2');
      return Response.json([{ number: 8 }], { headers: { link: `<${url.href}>; rel="next"` } });
    }
    throw new Error(`Unexpected inspection request ${url.href}`);
  };
  vi.stubGlobal('fetch', fetcher);
  return fixture;
}

it.each([[1, 2, 9], [9, 64, 79], [10, 63, 79], [10, 64, 80]])(
  'inspects %i failed logs and %i metadata files with a fresh final run read at request %i',
  async (failures, metadata, total) => {
    const { calls } = inspectionFixture(failures, metadata);
    await expect(inspectAction(inputs, context)).resolves.toMatchObject({ repairEligible: true, executionAuthorized: false });
    expect(calls).toHaveLength(total);
    expect(calls).toEqual([
      RUN, '/git/ref/heads/main', `${RUN}/jobs`,
      ...Array.from({ length: failures }, (_, i) => `/actions/jobs/${3 + i}/logs`),
      `/contents/${WORKFLOW}`, `/git/trees/${SHA}`, '/contents/package.json', '/contents/pnpm-lock.yaml',
      ...Array.from({ length: metadata - 2 }, (_, i) => `/contents/packages/p${2 + i}/package.json`),
      RUN,
    ]);
  },
);

it.each([{ head_sha: 'c'.repeat(40) }, { run_attempt: 2 }, { workflow_id: 10 }])('rejects a changed source on request 80: %j', async change => {
  const { calls, final } = inspectionFixture(10, 64);
  Object.assign(final, change);
  await expect(inspectAction(inputs, context)).rejects.toThrow('Inspection source run changed');
  expect(calls).toHaveLength(80);
  expect(calls.at(-1)).toBe(RUN);
});

it.each([{ run_id: 8 }, { run_attempt: 2 }, { head_sha: 'c'.repeat(40) }])('rejects mismatched job scope before source inspection: %j', async override => {
  const { calls, inventory } = inspectionFixture();
  Object.assign(inventory.jobs[0]!, override);
  await expect(inspectAction(inputs, context)).rejects.toThrow('Inspection job source');
  expect(calls.at(-1)).toBe(`${RUN}/jobs`);
});

it('refuses a stale branch before reading jobs', async () => {
  const fixture = inspectionFixture();
  fixture.branchTip = 'c'.repeat(40);
  await expect(inspectAction(inputs, context)).rejects.toThrow('head branch no longer matches');
  expect(fixture.calls.at(-1)).toBe('/git/ref/heads/main');
});

it('refuses a fork before reading jobs or logs', async () => {
  const { run, calls } = inspectionFixture();
  run.event = 'pull_request';
  run.pull_requests.push({ number: 8 });
  await expect(inspectAction(inputs, context)).rejects.toThrow('fork pull requests');
  expect(calls).toEqual([RUN, '/pulls/8']);
});

it('checks the next page before accepting an apparently unique pull request', async () => {
  const { run, calls } = inspectionFixture();
  run.event = 'pull_request';
  await expect(inspectAction(inputs, context)).rejects.toThrow('Could not resolve one pull request');
  expect(calls).toEqual([RUN, `/commits/${SHA}/pulls`, `/commits/${SHA}/pulls`]);
});

it.each([[1, 2], [1, 101], [11, 11]])('refuses incomplete or excessive job inventories (%i of %i)', async (jobs, total) => {
  const { inventory, calls } = inspectionFixture(jobs);
  inventory.total_count = total;
  await expect(inspectAction(inputs, context)).rejects.toThrow('Inspection job inventory');
  expect(calls.at(-1)).toBe(`${RUN}/jobs`);
});

it.each(['truncated', 'large tree', 'extra metadata', '.npmrc', 'packages/p/.npmrc'])('keeps %s evidence incomplete without reading metadata', async mode => {
  const { source, calls } = inspectionFixture(1, mode === 'extra metadata' ? 65 : 2);
  if (mode === 'truncated') source.truncated = true;
  if (mode === 'large tree') {
    for (let i = source.tree.length; i <= 12_000; i++) source.tree.push({ path: `src/${i}.ts`, size: 20, type: 'blob', mode: '100644' });
  }
  if (mode.endsWith('.npmrc')) source.tree.push({ path: mode, size: 20, type: 'blob', mode: '100644' });
  await expect(inspectAction(inputs, context)).resolves.toMatchObject({ reason: 'inspection-incomplete', repairEligible: false, executionAuthorized: false });
  expect(calls.at(-1)).toBe(`/git/trees/${SHA}`);
});

it('requires a new complete inspection after an interrupted metadata read', async () => {
  const fixture = inspectionFixture();
  fixture.interrupt = true;
  await expect(inspectAction(inputs, context)).rejects.toThrow('metadata stream interrupted');
  expect(fixture.calls.at(-1)).toBe('/contents/pnpm-lock.yaml');
  const recovered = inspectionFixture();
  await expect(inspectAction(inputs, context)).resolves.toMatchObject({ repairEligible: true, executionAuthorized: false });
  expect(recovered.calls[0]).toBe(RUN);
  expect(recovered.calls.at(-1)).toBe(RUN);
});
