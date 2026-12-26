import { describe, expect, it, vi } from 'vitest';

import { createGitHubDispatchClient, GitHubDispatchError, type FetchLike } from './github.js';

const TOKEN = 'github_pat_TESTTOKENVALUE0123456789';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(responder: (call: Call) => Response | Promise<Response>): { calls: Call[]; fetch: FetchLike } {
  const calls: Call[] = [];
  return {
    calls,
    fetch: async (url, init) => {
      const call = { url, init };
      calls.push(call);
      return responder(call);
    },
  };
}

const RUN = {
  id: 42, event: 'workflow_dispatch',
  display_title: 'Case Lab cl-1788198872643-48b5c5d4 flaky-failure',
  status: 'in_progress',
  conclusion: null,
  created_at: '2026-09-04T12:00:00Z',
  html_url: 'https://github.com/juan294/sutura-demo/actions/runs/42',
};

describe('createGitHubDispatchClient', () => {
  it('lists runs with the exact URL, query, and headers', async () => {
    const { calls, fetch } = fakeFetch(() => new Response(JSON.stringify({ total_count: 1, workflow_runs: [RUN] }), { status: 200 }));
    const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN, fetch });
    const runs = await client.listWorkflowRuns('case-lab.yml', { since: new Date('2026-09-03T12:00:00.000Z') });
    expect(runs).toEqual([{
      id: 42,
      displayTitle: 'Case Lab cl-1788198872643-48b5c5d4 flaky-failure',
      status: 'in_progress',
      conclusion: null,
      createdAt: '2026-09-04T12:00:00Z',
      htmlUrl: 'https://github.com/juan294/sutura-demo/actions/runs/42',
    }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://api.github.com/repos/juan294/sutura-demo/actions/workflows/case-lab.yml/runs?event=workflow_dispatch&per_page=100&created=%3E%3D2026-09-03T12%3A00%3A00.000Z',
    );
    expect(calls[0]?.init.method).toBe('GET');
    expect(calls[0]?.init.headers).toEqual({
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'sutura-case-lab',
    });
  });

  it('excludes monitor events and refuses incomplete accounting', async () => {
    const rows = [RUN, { ...RUN, id: 43, event: 'workflow_run' }];
    let total = 2;
    const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN,
      fetch: async () => Response.json({ total_count: total, workflow_runs: rows }) });
    const read = () => client.listWorkflowRuns('case-lab.yml', { since: new Date() });
    expect((await read()).map(row => row.id)).toEqual([42]);
    total++;
    await expect(read()).rejects.toMatchObject({ status: 'invalid-response' });
  });

  it('dispatches with exactly the given ref and inputs', async () => {
    const { calls, fetch } = fakeFetch(() => new Response(null, { status: 204 }));
    const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN, fetch });
    await client.dispatchWorkflow('case-lab.yml', 'main', { 'case-id': 'flaky-failure', 'request-id': 'cl-1788198872643-48b5c5d4' });
    expect(calls[0]?.url).toBe('https://api.github.com/repos/juan294/sutura-demo/actions/workflows/case-lab.yml/dispatches');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBe('{"ref":"main","return_run_details":true,"inputs":{"case-id":"flaky-failure","request-id":"cl-1788198872643-48b5c5d4"}}');
  });

  it('maps failures to errors that never carry the token or the response body', async () => {
    const { fetch } = fakeFetch(() => new Response(`token owner ${TOKEN} secret body`, { status: 403 }));
    const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN, fetch });
    let caught: unknown;
    try {
      await client.dispatchWorkflow('case-lab.yml', 'main', {});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GitHubDispatchError);
    const error = caught as GitHubDispatchError;
    expect(error.operation).toBe('dispatch');
    expect(error.status).toBe(403);
    expect(JSON.stringify({ ...error, message: error.message, stack: error.stack })).not.toContain(TOKEN);
    expect(error.message).not.toContain('secret body');
  });

  it('rejects malformed run listings and network failures without dispatching', async () => {
    for (const body of ['not json', '{"workflow_runs":"x"}', '{"workflow_runs":[{"id":"1"}]}']) {
      const { fetch } = fakeFetch(() => new Response(body, { status: 200 }));
      const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN, fetch });
      await expect(client.listWorkflowRuns('case-lab.yml', { since: new Date() })).rejects.toMatchObject({
        name: 'GitHubDispatchError', operation: 'list-runs', status: 'invalid-response',
      });
    }
    const failing = createGitHubDispatchClient({
      repository: 'juan294/sutura-demo', token: TOKEN,
      fetch: async () => { throw new TypeError('fetch failed'); },
    });
    await expect(failing.listWorkflowRuns('case-lab.yml', { since: new Date() })).rejects.toMatchObject({ status: 'network' });
  });

  it('aborts a request that exceeds the timeout', async () => {
    const client = createGitHubDispatchClient({
      repository: 'juan294/sutura-demo', token: TOKEN, timeoutMs: 20,
      fetch: (_url, init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        });
      }),
    });
    await expect(client.listWorkflowRuns('case-lab.yml', { since: new Date() })).rejects.toMatchObject({ status: 'timeout' });
  });

  it('refuses an invalid repository or token before any request', () => {
    expect(() => createGitHubDispatchClient({ repository: 'juan294', token: TOKEN })).toThrow('repository must be owner/name');
    expect(() => createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: '' })).toThrow('token must be a non-empty string');
  });
});

it('keeps the timeout through the final byte and cancels oversized accounting bodies', async () => {
  let canceled = false;
  const read = (stream: (signal: AbortSignal) => ReadableStream<Uint8Array>) => createGitHubDispatchClient({
    repository: 'juan294/sutura-demo', token: TOKEN, timeoutMs: 20,
    fetch: async (_url, init) => new Response(stream(init.signal!)),
  }).listWorkflowRuns('case-lab.yml', { since: new Date() });
  await expect(read(signal => new ReadableStream({
    start(controller) {
      const t = setTimeout(() => controller.close(), 300);
      signal.addEventListener('abort', () => { clearTimeout(t); controller.error(signal.reason); });
    },
  }))).rejects.toMatchObject({ status: 'timeout' });
  await expect(read(() => new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2_097_153)); },
    cancel() { canceled = true; },
  }))).rejects.toMatchObject({ status: 'invalid-response' });
  expect(canceled).toBe(true);
});

it('requires an exact run id and links on GitHub 200 and never follows a redirected write', async () => {
  const owner = 'juan294/sutura-demo';
  const run = { workflow_run_id: RUN.id, run_url: 'https://api.github.com/repos/' + owner + '/actions/runs/42', html_url: RUN.html_url };
  const submit = (result: Response) => createGitHubDispatchClient({ repository: owner, token: TOKEN, fetch: async (_, init) => {
    expect(init.redirect).toBe('error');
    return result;
  } }).dispatchWorkflow('case-lab.yml', 'main', {});
  await expect(submit(Response.json(run))).resolves.toEqual(42);
  await expect(submit(new Response(null, { status: 204 }))).resolves.toBeUndefined();
  for (const data of [{}, { ...run, workflow_run_id: 43 }, { ...run, run_url: 'https://other.invalid/' },
    { ...run, html_url: RUN.html_url + '0' }, { ...run, workflow_run_id: undefined, run_number: 42 }]) {
    await expect(submit(Response.json(data))).rejects.toMatchObject({ status: 'invalid-response' });
  }
  await expect(submit(new Response(null, { status: 201 }))).rejects.toMatchObject({ status: 'invalid-response' });
  await expect(submit(new Response(null, { status: 429, headers: { 'Retry-After': '120' } })))
    .rejects.toMatchObject({ status: 429, retryAfterSeconds: 120 });
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-04T11:58:00.555Z') });
  try {
    const retryAt = 'Fri, 04 Sep 2026 12:00:00 GMT';
    await expect(submit(new Response(null, { status: 429, headers: { 'Retry-After': retryAt } })))
      .rejects.toMatchObject({ status: 429, retryAfterSeconds: 120 });
  } finally { vi.useRealTimers(); }
});

it('refuses incomplete limits, invalid times, duplicate rows and an unrelated run link', async () => {
  for (const rows of [[{ ...RUN, created_at: 'yesterday' }], [{ ...RUN, created_at: '2026-02-31T12:00:00Z' }],
    [{ ...RUN, id: -10 }], [RUN, RUN], [{ ...RUN, html_url: RUN.html_url + '0' }], [{ ...RUN, status: 'unexpected' }],
    [{ ...RUN, head_branch: 'non-main' }], [{ ...RUN, repository: { full_name: 'other/repo' } }], [{ ...RUN, path: 'wrong.yml' }]]) {
    const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN,
      fetch: async () => Response.json({ total_count: rows.length, workflow_runs: rows }) });
    await expect(client.listWorkflowRuns('case-lab.yml', { since: new Date() })).rejects.toMatchObject({ status: 'invalid-response' });
  }
});

it('never sends an expired request and shares the deadline through the GitHub response body', async () => {
  let sends = 0;
  const controller = new AbortController();
  const client = createGitHubDispatchClient({ repository: 'juan294/sutura-demo', token: TOKEN,
    fetch: async (_url, init) => {
      sends++;
      return new Response(new ReadableStream({
        start(stream) {
          const t = setTimeout(() => stream.close(), 125);
          init.signal?.addEventListener('abort', () => { clearTimeout(t); stream.error(init.signal?.reason); });
        },
      }));
    } });
  const send = () => client.dispatchWorkflow('case-lab.yml', 'main', {}, controller.signal);
  const started = send();
  controller.abort();
  await expect(started).rejects.toMatchObject({ status: 'timeout' });
  await expect(send()).rejects.toMatchObject({ status: 'timeout' });
  expect(sends).toBe(1);
});
