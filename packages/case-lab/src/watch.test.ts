/// <reference lib="dom" />
import { readFileSync } from 'node:fs';
import { canonicalJson } from './canonical.js';
import { createCaseLabResult, MAX_RESULT_BYTES } from './result.js';
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';
import { main } from './client-app.js';

const id = 'cl-1797769967564-c5336c9b';
const run = {
  id: 50625615145, display_title: `Case Lab ${id} python-repair`, event: 'workflow_dispatch',
  path: '.github/workflows/case-lab.yml', repository: { full_name: 'juan294/sutura-demo' },
  html_url: 'https://github.com/juan294/sutura-demo/actions/runs/50625615145',
  status: 'completed', conclusion: 'failure',
};
const valid = { schemaVersion: 'sutura-case-lab-result-v1', requestId: id, caseId: 'python-repair', mode: 'live',
  links: { workflowRun: run.html_url }, release: { version: '0.5.3', actionSha: 'b'.repeat(40) }, identity: { controllerSha: 'a'.repeat(40), demoSha: 'c'.repeat(40) },
  expectedOutcome: 'fixed', matchesExpectation: false, outcome: 'refused', cost: { status: 'unavailable', inferenceUsd: 0, sandboxUsd: 0 },
  resultHash: 'a'.repeat(64), createdAt: '2026-12-20T08:00:00.000Z' };
const missing = () => new Response(null, { status: 404 });
const active = { ...run, status: 'in_progress', conclusion: null };
let dom: JSDOM;
const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
async function openResult(raw: () => Response | Promise<Response> = missing,
  status: (url: string, signal: AbortSignal) => Response | Promise<Response> = () => Response.json({ workflow_runs: [run] }), query = id) {
  vi.useFakeTimers();
  dom = new JSDOM('<main data-page="result" data-site-root="/lab/"></main>', { url: 'https://example.test/lab/result/?id=' + query, pretendToBeVisual: true });
  const calls = { raw: 0, list: 0, detail: 0, writes: 0 };
  vi.stubGlobal('document', dom.window.document);
  vi.stubGlobal('window', dom.window);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if ((init?.method ?? 'GET') !== 'GET') calls.writes++;
    if (url.includes('/results/')) { calls.raw++; return raw(); }
    if (url.includes('/requests/')) return status(url, init!.signal!);
    if (url.includes('/workflows/')) calls.list++; else calls.detail++;
    return status(url, init!.signal!);
  });
  main();
  await advance();
  return calls;
}
afterEach(() => {
  window.dispatchEvent(new window.Event('pagehide'));
  dom.window.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('ends a completed failure after two grace reads and lets the visitor recover a late file', async () => {
  let available = false;
  const calls = await openResult(() => available ? Response.json(valid) : missing());
  await advance(45_000);
  expect(document.body.textContent).toContain('No result was available at the last check');
  expect(document.querySelector('a[href*="actions/runs"]')?.getAttribute('href')).toBe(run.html_url);
  expect(calls).toEqual({ raw: 3, list: 1, detail: 0, writes: 0 });
  await advance(90_000);
  expect(calls.raw).toBe(3);
  available = true;
  document.querySelector('button')!.click();
  await advance();
  expect(document.querySelector('.verdict')).toBeTruthy();
  expect(calls.raw).toBe(4);
});
it('accepts a published result at the last grace check despite workflow failure', async () => {
  let n = 0;
  const calls = await openResult(() => ++n === 3 ? Response.json(valid) : missing());
  await advance(60_000);
  expect(document.querySelector('.verdict')).toBeTruthy();
  expect(calls.list).toBe(1);
});
it('binds once and keeps status reads below the budget while raw stays responsive', async () => {
  const calls = await openResult(missing, url => Response.json(url.includes('/workflows/') ? { workflow_runs: [active] } : active));
  await advance(188_282);
  expect(calls).toEqual({ raw: 13, list: 1, detail: 3, writes: 0 });
  // Signed-out GitHub gzip captures, 26 December 2026.
  expect(5 * (22_969 * calls.list + 1961 * calls.detail)).toBeLessThan(13 * 22_969);
  await advance(3_000_000);
  expect(calls.detail).toBeLessThan(36);
  expect(document.body.textContent).toContain('Stopped waiting');
  const snapshot = { ...calls };
  await advance(300_000);
  expect(calls).toEqual(snapshot);
});
it('limits discovery and rejects collisions and mismatched identities', async () => {
  const calls = await openResult(missing, () => Response.json({ workflow_runs: [run, { ...run, id: run.id + 1 }] }));
  await advance(190_000);
  expect(calls.list).toBe(3);
  expect(calls.detail).toBe(0);
  expect(document.querySelector('a[href*="/actions/runs/"]')).toBeNull();
});
it('keeps malformed data visible and observes the rate floor across reconnects', async () => {
  let fixed = false;
  const calls = await openResult(() => Response.json(fixed ? valid : { ...valid, caseFile: {} }),
    () => new Response(null, { status: 429, headers: { 'Retry-After': '600' } }));
  expect(document.body.textContent).toMatch(/invalid/i);
  await advance(30_000);
  window.dispatchEvent(new window.Event('online'));
  await advance(60_000);
  expect(calls.list).toBe(1);
  fixed = true;
  await advance(15_000);
  expect(document.querySelector('.verdict')).toBeTruthy();
});
it('aborts stalled status and pauses while hidden', async () => {
  let aborted = 0;
  const calls = await openResult(missing, (_, signal) => new Promise<Response>((_, reject) => {
    signal.addEventListener('abort', () => { aborted++; reject(new Error('aborted')); });
  }));
  await advance(16_000);
  expect([aborted, calls.raw]).toEqual([1, 2]);
  Object.defineProperty(document, 'hidden', { configurable: true, value: true });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await advance(80_000);
  expect(calls.raw).toBe(2);
  Object.defineProperty(document, 'hidden', { value: false });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await advance();
  expect(calls.raw).toBe(3);
});
it('never polls for an invalid address', async () => {
  expect(await openResult(missing, undefined, 'bad')).toEqual({ raw: 0, list: 0, detail: 0, writes: 0 });
});

it('allows exactly 4 MiB and the publisher LF, but rejects another byte or a truncated body', async () => {
  const caseFile = JSON.parse(readFileSync(new URL('./__fixtures__/live-36975022285-python-repair-fixed-case-file.json', import.meta.url), 'utf8'));
  const published = () => canonicalJson(createCaseLabResult({
    schemaVersion: 'sutura-case-lab-result-v1', requestId: id, caseId: 'python-repair', mode: 'live',
    release: valid.release, identity: { controllerSha: 'c'.repeat(40), demoSha: 'a2888b7b5e7b97f239d04c04543c910d36759a7b' },
    outcome: 'fixed', expectedOutcome: 'fixed', matchesExpectation: true, links: valid.links, caseFile,
    cost: { inferenceUsd: 0, sandboxUsd: 0, status: 'unavailable' }, createdAt: valid.createdAt,
  }));
  caseFile.diagnosis.errorExcerpt += 'a'.repeat(MAX_RESULT_BYTES - Buffer.byteLength(published()));
  const json = published();
  expect(Buffer.byteLength(json)).toBe(MAX_RESULT_BYTES);
  const inputs = [json + '\n\n', json.slice(0, -1), json + '\n'];
  const calls = await openResult(() => new Response(inputs.shift()));
  expect(document.body.textContent).toMatch(/invalid/i);
  await advance(15_000);
  expect(document.body.textContent).toMatch(/invalid/i);
  await advance(30_000);
  expect(calls.raw).toBe(3);
  expect(document.querySelector('.verdict')).toBeTruthy();
});
it('falls back from an invalid hint, then binds only the exact case and repository on a later search', async () => {
  let n = 0;
  const calls = await openResult(missing, url => {
    if (!url.includes('/workflows/')) return Response.json({ ...run, id: 33, event: 'push' });
    n++;
    const other = { ...run, repository: { full_name: 'example/demo' } };
    return Response.json({ workflow_runs: [other, n === 3 ? run : { ...run, display_title: 'Case Lab ' + id + ' javascript-repair' }] });
  }, id + '&case=python-repair&run=33');
  await advance(89_999);
  expect(document.querySelector('a[href*="actions/runs"]')).toBeNull();
  await advance(45_001);
  // The list at 90s replaces the raw timer due at that same instant.
  expect(calls).toEqual({ raw: 8, list: 3, detail: 1, writes: 0 });
  expect(document.body.textContent).toContain('Workflow failed');
});
it('rejects a stale request and a mismatched case before displaying corrected content', async () => {
  const queue = [{ ...valid, requestId: 'cl-1797413721123-56706d0a' }, { ...valid, caseId: 'javascript-repair' }, valid];
  const calls = await openResult(() => Response.json(queue.shift()), undefined, id + '&case=python-repair');
  await advance(15_000);
  expect(document.body.textContent).toMatch(/invalid/i);
  await advance(30_000);
  expect(calls.raw).toBe(3);
  expect(document.querySelector('.verdict')).toBeTruthy();
});
it('retains the later rate floor on manual checks and visibility changes', async () => {
  let attempts = 0;
  const calls = await openResult(() => ++attempts > 1 ? Response.json(valid) : new Response(null, { status: 403,
    headers: { 'Retry-After': '60', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + 600) } }));
  await advance(45_000);
  const retry = document.querySelector('button')!;
  expect(retry.hidden).toBe(false);
  retry.click();
  window.dispatchEvent(new window.Event('online'));
  await advance(550_000);
  expect(calls.raw).toBe(1);
  await advance(6000);
  retry.click();
  retry.click();
  await advance();
  expect(calls.raw).toBe(2);
  expect(document.querySelector('.verdict')).toBeTruthy();
});
it('discards a late reply from the previous navigation', async () => {
  let resolve!: (response: Response) => void;
  const late = new Promise<Response>(done => { resolve = done; });
  const calls = await openResult(() => late);
  window.history.replaceState(null, '', '?id=bad');
  main();
  resolve(Response.json(valid));
  await advance(61_000);
  expect(document.body.textContent).toContain('Unknown result id');
  expect(calls.list).toBe(0);
});

it('expires before any new read when the computer wakes after the deadline', async () => {
  const calls = await openResult(missing, () => Response.json({ workflow_runs: [active] }));
  vi.setSystemTime(Date.now() + 3_600_000);
  await advance(31_000);
  expect(calls).toEqual({ raw: 1, list: 1, detail: 0, writes: 0 });
  expect(document.body.textContent).toContain('Stopped waiting');
});

it('cancels a held detail when the raw result is ready and ignores the out-of-order reply', async () => {
  let n = 0;
  let detail!: AbortSignal;
  let release!: (response: Response) => void;
  const calls = await openResult(() => ++n === 3 ? Response.json(valid) : missing(), (url, signal) => {
    if (url.includes('/workflows/')) return Response.json({ workflow_runs: [active] });
    detail = signal;
    return new Promise<Response>(resolve => { release = resolve; });
  });
  await advance(30_000);
  expect(detail.aborted).toBe(true);
  release(Response.json(run));
  await advance(60_000);
  expect(calls).toEqual({ raw: 3, list: 1, detail: 1, writes: 0 });
  expect(document.querySelector('.verdict')).toBeTruthy();
});

it('separates invalid UTF-8 from transport errors and shows rate limits immediately', async () => {
  let n = 0;
  await openResult(() => ++n === 1 ? new Response(new Uint8Array([0xff])) : new Response(null, { status: 429 }));
  expect(document.body.textContent).toMatch(/invalid/i);
  await advance(15_000);
  expect(document.body.textContent).toMatch(/rate limit/i);
  await advance(30_000);
  document.querySelector('button')!.click();
  expect(document.body.textContent).toMatch(/Workflow failed.*rate limit/i);
});
it('does not burn the discovery budget on repeated offline resumes', async () => {
  const calls = await openResult(missing, () => Response.json({ workflow_runs: [] }));
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
  await advance(15_000);
  const snapshot = { ...calls };
  for (let i = 0; i < 3; i++) {
    window.dispatchEvent(new window.Event('pagehide'));
    window.dispatchEvent(new window.Event('pageshow'));
    await advance();
  }
  expect(calls).toEqual(snapshot);
  Object.defineProperty(window.navigator, 'onLine', { value: true });
  window.dispatchEvent(new window.Event('online'));
  await advance();
  expect(calls.raw).toBe(snapshot.raw + 1);
});

it('prefers the verified owner of a claimed request over a canceled duplicate hint', async () => {
  let n = 0;
  let claims = 0;
  const calls = await openResult(() => ++n === 5 ? Response.json(valid) : missing(), url => {
    if (url.includes('/requests/')) {
      claims++;
      return Response.json({ schemaVersion: 'sutura-case-lab-claim-v1', parentRunId: run.id, parentAttempt: 1,
        caseId: valid.caseId, requestId: id, repositoryId: 1348655312 });
    }
    return Response.json({ ...(url.endsWith('/42') ? { ...run, id: 42, conclusion: 'cancelled' } : active),
      run_attempt: 1, repository: { ...run.repository, id: 1348655312 } });
  }, id + '&v=2&case=python-repair&run=42');
  expect(document.querySelector('a[href*="actions/runs"]')?.getAttribute('href')).toBe(run.html_url);
  expect(claims).toBe(1);
  await advance(60_000);
  expect(calls.list).toBe(0);
  expect(document.querySelector('.verdict')).toBeTruthy();
});
it('leaves an unowned completion uncertain and offers another read', async () => {
  await openResult(missing, url => url.includes('/requests/') ? missing() : Response.json({ workflow_runs: [run] }), id + '&v=2');
  await advance(45_000);
  expect(document.body.textContent).toMatch(/ownership|owner .*confirmed/i);
  expect(document.body.textContent).not.toContain('Workflow failed');
  expect(document.querySelector('a[href*="actions/runs"]')).toBeNull();
  expect(document.querySelector('button')?.textContent).toBe('Check again');
});
