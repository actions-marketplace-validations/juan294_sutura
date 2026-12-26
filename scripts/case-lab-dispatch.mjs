// Run after the Case Lab build. All requests stay on one disposable loopback listener.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import * as api from '../packages/case-lab/api/dispatch.js';
import health from '../packages/case-lab/api/health.js';
import { FORBIDDEN_DISPATCHER_ENV } from '../packages/case-lab/dist/dispatcher.js';

const nativeFetch = globalThis.fetch;
const origin = 'https://case.example.org';
const selection = { caseId: 'flaky-failure', requestId: 'cl-' + Date.now() + '-11223344' };
const text = JSON.stringify(selection);
const run = {
  workflow_run_id: 42, run_url: 'https://api.github.com/repos/juan294/sutura-demo/actions/runs/42',
  html_url: 'https://github.com/juan294/sutura-demo/actions/runs/42',
};
let lists = 0;
const writes = [];
let scenario = 'ok';
function github(req, res) {
  if (req.method === 'GET') {
    lists++;
    if (scenario === 'lost read') return res.destroy();
    if (scenario === 'throttle') return res.writeHead(429, { 'Retry-After': '120' }).end();
    if (scenario === 'headers') return setTimeout(() => res.end('{}'), 125);
    if (scenario === 'oversize') return res.end(' '.repeat(2_097_153));
    return res.end(JSON.stringify({ total_count: 0, workflow_runs: [] }));
  }
  let raw = '';
  req.on('data', chunk => { raw += chunk; });
  req.on('end', () => {
    writes.push(JSON.parse(raw));
    if (scenario === 'lost write') return res.destroy();
    if (scenario === 'reject') return res.writeHead(422).end();
    if (scenario === 'empty') return res.writeHead(204).end();
    if (scenario === 'body') {
      res.writeHead(200).flushHeaders();
      return setTimeout(() => res.end(JSON.stringify(run)), 125);
    }
    res.end(JSON.stringify(run));
  });
}
const server = createServer(async (req, res) => {
  if (req.url.startsWith('/repos/')) return github(req, res);
  if (req.url === '/parsed') req.body = selection; // A lossy helper must never replace the wire bytes.
  const input = new Request(base + req.url, {
    method: req.method, headers: req.headers, duplex: 'half',
    body: req.method === 'POST' ? req.iterator({ destroyOnReturn: false }) : undefined,
  });
  const result = await (req.url === '/api/health' ? health.fetch(input)
    : req.url === '/short' ? api.dispatchWithin(input, 15) : api.default.fetch(input));
  res.writeHead(result.status, Object.fromEntries(result.headers));
  res.end(await result.text());
});
console.log('Opening disposable loopback HTTP server', process.pid, process.cwd(), 'close in finally');
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
console.log(base);
globalThis.fetch = (input, init) => {
  const url = new URL(input);
  assert.equal(url.origin, 'https://api.github.com');
  assert.equal(url.pathname, '/repos/juan294/sutura-demo/actions/workflows/case-lab.yml/' + (init.method === 'GET' ? 'runs' : 'dispatches'));
  return nativeFetch(base + url.pathname + url.search, init);
};
async function post(body = text, path = '/api/dispatch') {
  const res = await nativeFetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('access-control-allow-origin'), origin);
  return { status: res.status, data: await res.json(), wait: res.headers.get('retry-after') };
}
try {
  for (const key of FORBIDDEN_DISPATCHER_ENV) delete process.env[key];
  process.env.CASE_LAB_GITHUB_TOKEN = 'local-placeholder';
  process.env.CASE_LAB_SITE_ORIGIN = origin;
  process.env.CASE_LAB_ENABLED = 'false';
  const preflight = await nativeFetch(base + '/api/dispatch', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal((await post()).status, 503);
  process.env.CASE_LAB_ENABLED = 'true';
  assert.equal((await (await nativeFetch(base + '/api/health')).json()).enabled, true);
  assert.equal((await post(text, '/api/health')).status, 404);
  assert.equal((await post('')).status, 400);
  assert.equal((await post(' '.repeat(1025))).status, 413);
  assert.equal((await post(text.padEnd(257))).status, 400);
  assert.equal((await post(text.replace('{', '{"caseId":"python-repair",'), '/parsed')).status, 400);
  assert.equal((await post(JSON.stringify(text), '/parsed')).status, 400);
  const padded = request(base + '/parsed', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  padded.write(text);
  padded.end(' '.repeat(257 - Buffer.byteLength(text)));
  const [paddedResponse] = await once(padded, 'response', { signal: AbortSignal.timeout(2000) });
  assert.equal(paddedResponse.statusCode, 400);
  paddedResponse.resume();
  const stalled = request(base + '/short', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  try {
    stalled.write('{');
    const [res] = await once(stalled, 'response', { signal: AbortSignal.timeout(2_000) });
    assert.equal(res.statusCode, 408);
    res.resume();
  } finally { stalled.destroy(); }
  assert.equal(lists, 0);
  for (scenario of ['oversize', 'lost read', 'headers', 'throttle']) {
    const result = await post(text, scenario === 'headers' ? '/short' : '/api/dispatch');
    assert.equal(result.data.state, 'refused');
    if (scenario === 'throttle') assert.equal(result.wait, '120');
  }
  assert.equal(writes.length, 0);
  for (scenario of ['ok', 'empty', 'lost write', 'body', 'reject']) {
    const before = writes.length;
    const { data, status } = await post(text, scenario === 'body' ? '/short' : scenario === 'ok' ? '/parsed' : '/api/dispatch');
    assert.equal(writes.length, before + 1, scenario);
    assert.deepEqual(writes.at(-1), {
      ref: 'main', return_run_details: true, inputs: { 'case-id': selection.caseId, 'request-id': selection.requestId },
    });
    assert.equal(data.requestId, selection.requestId);
    if (scenario === 'ok' || scenario === 'empty') {
      assert.equal(status, 202);
      assert.equal(data.workflowRunId, scenario === 'ok' ? 42 : undefined);
    } else assert.equal(data.state, scenario === 'reject' ? 'refused' : 'unknown');
  }
  console.log({ lists, writes: writes.length, preflightWrites: 0 });
} finally {
  globalThis.fetch = nativeFetch;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
  console.log('Closed', base);
}
