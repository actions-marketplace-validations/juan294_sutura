import assert from 'node:assert/strict';
import { mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { widths } from './case-lab-widths.mjs';
import { chromium } from 'playwright';

import {
  buildSite, createStaticServer, listen, loadRelease, MAX_RESULT_BYTES,
  publishResult, replayCatalog, validateCaseLabResult,
} from '../packages/case-lab/dist/index.js';

// Public run identities from the December audit. The late publication is synthetic.
const failures = [
  { id: 49765473079, requestId: 'cl-1797413721123-56706d0a', caseId: 'javascript-repair' },
  { id: 50625615145, requestId: 'cl-1797769967564-c5336c9b', caseId: 'python-repair' },
];
const raw = 'https://raw.githubusercontent.com/juan294/sutura-demo/case-lab-results/results/';
const list = 'https://api.github.com/repos/juan294/sutura-demo/actions/workflows/case-lab.yml/runs';
const workflow = 'https://github.com/juan294/sutura-demo/actions/workflows/case-lab.yml';
const terminal = 'No result was available at the last check';

async function checkResult(page, result) {
  const { mode, outcome, requestId, resultHash, matchesExpectation, links } = result;
  const tone = { fixed: 'accepted', refused: 'refused', 'gave-up': 'inconclusive', 'flaky-no-patch': 'inconclusive', 'infra-stop': 'stopped' };
  await page.locator(`.verdict-${tone[outcome]}`).waitFor().catch(async error => {
    throw new Error(`${requestId} expected ${outcome}, saw ${(await page.locator('main').innerText()).slice(0, 300)}`, { cause: error });
  });
  assert(await page.locator(`.docket .badge-mode-${mode}`).isVisible(), requestId);
  assert(await page.locator(`.docket .badge-outcome-${outcome}`).isVisible(), requestId);
  assert.equal((await page.locator('.verdict-reason').innerText()).includes('did not match'), !matchesExpectation, requestId);
  assert.equal(await page.locator('.hash code').textContent(), resultHash, requestId);
  assert((await page.locator('.identity code').allTextContents()).includes(requestId), requestId);
  await widths(page, requestId);
  const hrefs = await page.locator('main a').evaluateAll(nodes => nodes.map(a => a.getAttribute('href')));
  for (const [key, href] of Object.entries(links)) {
    if (key === 'refusalComment' && new URL(href).hash && !hrefs.includes(href)) {
      assert.match(await page.locator('main').textContent(), /Refusal report \(link withheld/u);
    } else assert(hrefs.includes(href), `${requestId} missing ${key}`);
  }
}

async function checkFailure(page, origin, control, { id, requestId, caseId }, atGrace) {
  const html_url = `https://github.com/juan294/sutura-demo/actions/runs/${id}`;
  const run = {
    id, html_url, display_title: `Case Lab ${requestId} ${caseId}`,
    event: 'workflow_dispatch', path: '.github/workflows/case-lab.yml',
    repository: { full_name: 'juan294/sutura-demo' }, status: 'completed', conclusion: 'failure',
  };
  const result = publishResult({
    caseId, requestId, outcome: 'infra-stop', links: { workflowRun: html_url },
    controllerSha: 'a'.repeat(40), demoSha: 'b'.repeat(40),
    now: () => new Date('2026-12-26T00:00:00Z'),
  });
  const bytes = JSON.stringify(result) + '\n';
  const address = `${origin}/result/?id=${requestId}`;
  const reads = [];
  Object.assign(control, { run, requestId, bytes: undefined, reads });
  await page.goto(address);
  const link = page.locator(`main a[href="${html_url}"]`).first();
  await link.waitFor();
  assert.deepEqual(reads, ['raw', 'list']);
  await widths(page, 'waiting');
  const tick = async ms => {
    const finished = page.waitForResponse(response => response.url() === raw + requestId + '.json');
    await page.clock.runFor(ms);
    await finished;
  };
  assert(!await page.getByRole('button', { name: 'Check again' }).isVisible());
  await tick(15_000);
  assert(!((await page.locator('main').innerText()).includes(terminal)));
  if (atGrace) control.bytes = bytes;
  await page.clock.runFor(29_999);
  assert.deepEqual(reads, ['raw', 'list', 'raw'], `${id} must wait until +45s for the last read`);
  await tick(1);
  if (atGrace) await checkResult(page, result);
  else {
    const status = page.locator('[role="status"][aria-live="polite"]');
    await status.filter({ hasText: terminal }).waitFor().catch(async error => {
      throw new Error(`${id} expected "${terminal}" at +45s after ${reads.join(', ')}, saw ${await page.locator('main').innerText()}`, { cause: error });
    });
    await widths(page, 'terminal');
    assert.match(await status.innerText(), /Workflow failed/u);
    assert(await link.isVisible());
    assert(await page.locator('main a[href="/"]').first().isVisible());
  }
  await page.clock.runFor(90_000);
  assert.deepEqual(reads, ['raw', 'list', 'raw', 'raw'], `${id} must stop after the +45s read`);
  if (!atGrace) {
    control.bytes = bytes;
    await page.getByRole('button', { name: 'Check again', exact: true }).press('Enter');
    await checkResult(page, result);
    assert(await page.locator('main:focus').count(), 'Keep keyboard focus on the recovered view');
    await page.clock.runFor(90_000);
    assert.deepEqual(reads, ['raw', 'list', 'raw', 'raw', 'raw']);
  }
  assert.equal(page.url(), address);
  console.log(`${id} raw 0/15/45s, one list, result at ${atGrace ? '45s' : 'manual check'}`);
}

async function checkHistory(page, origin, control, directory) {
  const files = (await readdir(directory)).filter(name => /^cl-.*\.json$/u.test(name)).sort();
  assert.equal(files.length, 21, 'CASE_LAB_HISTORY requires the 21 original public result files');
  const versions = new Set();
  let matches = 0;
  for (const name of files) {
    const file = await open(join(directory, name), 'r');
    let bytes;
    try {
      const info = await file.stat();
      assert(info.isFile() && info.size <= MAX_RESULT_BYTES + 1, name);
      bytes = await file.readFile();
    } finally { await file.close(); }
    const result = validateCaseLabResult(JSON.parse(bytes.toString('utf8')));
    assert.equal(name, result.requestId + '.json');
    assert.equal(result.mode, 'live');
    versions.add(result.release.version);
    if (result.matchesExpectation) matches++;
    Object.assign(control, { requestId: result.requestId, bytes, reads: [] });
    await page.goto(`${origin}/result/?id=${result.requestId}`);
    await checkResult(page, result);
    assert.deepEqual(control.reads, ['raw'], name);
  }
  assert(versions.has('0.2.0') && versions.has('0.5.3'), 'Historical release range changed');
  assert.equal(matches, 17);
  console.log(`Rendered ${files.length} original results, ${matches} matching expectations, releases ${[...versions].join(', ')}`);
}

async function checkStarts(browser, origin) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  const writes = [];
  const reads = [];
  let reply;
  let run;
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async (route, request) => {
    const url = new URL(request.url());
    if (url.origin === origin) {
      if (url.pathname === '/api/health') return route.fulfill({ json: { enabled: true } });
      if (url.pathname === '/api/dispatch' && request.method() === 'POST') {
        const { caseId, requestId } = request.postDataJSON();
        const resultPath = `/result/?id=${requestId}&case=${caseId}&v=2`;
        writes.push({ caseId, requestId, resultPath });
        if (page.url() !== origin + '/#' + resultPath.split('?')[1] ||
          await page.locator('#live-result').textContent() !== origin + resultPath ||
          await page.locator('.button-live:enabled').count()) errors.push('Missing recovery address or another enabled start at submission');
        run = { id: 310, event: 'workflow_dispatch', path: '.github/workflows/case-lab.yml',
          display_title: `Case Lab ${requestId} ${caseId}`, status: 'in_progress', repository: { full_name: 'juan294/sutura-demo' } };
        if (reply === 'lost') return route.abort();
        if (reply === 'truncated') return route.fulfill({ status: 202, body: '{"caseId":' });
        return route.fulfill({ status: 202, json: { requestId, caseId, mode: 'live', resultPath, workflowRunId: reply === 'hint' ? run.id : undefined } });
      }
      if (request.method() === 'GET') return route.continue();
    }
    const headers = { 'Access-Control-Allow-Origin': origin };
    if (request.method() === 'GET' && url.href === raw + writes.at(-1)?.requestId + '.json') {
      reads.push('raw');
      return route.fulfill({ status: 404, headers });
    }
    if (url.origin + url.pathname === list) {
      reads.push('list');
      return route.fulfill({ json: { workflow_runs: [run] }, headers });
    }
    if (url.href === 'https://api.github.com/repos/juan294/sutura-demo/actions/runs/310') {
      reads.push('detail');
      return route.fulfill({ json: run, headers });
    }
    errors.push('Unexpected request ' + url);
    return route.abort();
  });
  for (const mode of ['lost', 'truncated', 'hint', 'discovery']) {
    reply = mode;
    const before = writes.length;
    reads.length = 0;
    await page.goto(origin + '/');
    await page.locator('.button-live:enabled').first().evaluate(button => { button.click(); button.click(); });
    if (mode === 'lost' || mode === 'truncated') {
      await page.locator('#live-status').filter({ hasText: 'Start unconfirmed' }).waitFor();
      await widths(page, 'unconfirmed');
      await page.reload();
      await page.locator('#dismiss-start').waitFor();
      await page.locator('#live-result').click();
    }
    await page.locator('a[href$="/actions/runs/310"]').waitFor();
    assert.equal(page.url(), origin + writes.at(-1).resultPath + (mode === 'hint' ? '&run=310' : ''));
    assert.deepEqual(reads, ['raw', mode === 'hint' ? 'detail' : 'list']);
    await page.goBack();
    await page.locator('#dismiss-start').waitFor();
    assert.equal(await page.locator('.button-live:enabled').count(), 0);
    await page.locator('#dismiss-start').click();
    assert.equal(await page.locator('.button-live:enabled').count(), 5);
    assert.equal(writes.length, before + 1);
    assert.deepEqual(errors, []);
    console.log(mode, 'one POST, reads', reads.join(' + '), 'Back preserved the address');
  }
  assert.equal(new Set(writes.map(item => item.requestId)).size, writes.length);
  await page.close();
}

async function checkSite(browser, origin, catalog) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  const control = {};
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', (route, request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET') {
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue();
      const headers = { 'Access-Control-Allow-Origin': origin };
      if (url.href === raw + control.requestId + '.json') {
        control.reads.push('raw');
        return route.fulfill({ headers, contentType: 'application/json', status: control.bytes ? 200 : 404, body: control.bytes ?? '{}' });
      }
      if (control.run && url.origin + url.pathname === list) {
        control.reads.push('list');
        return route.fulfill({ headers, json: { workflow_runs: [control.run], total_count: 1 } });
      }
    }
    errors.push(`Unexpected ${request.method()} ${url.href}`);
    return route.abort();
  });
  await page.clock.install({ time: new Date('2026-12-25T23:59:00Z') });
  await page.clock.pauseAt(new Date('2026-12-26T00:00:00Z'));
  for (const failure of failures) {
    await checkFailure(page, origin, control, failure, false);
    await checkFailure(page, origin, control, failure, true);
  }
  Object.assign(control, { run: undefined, requestId: undefined, reads: [] });
  await page.goto(origin + '/result/?id=invalid');
  assert.match(await page.locator('main').innerText(), /unknown|invalid/iu);
  await widths(page, 'invalid');
  await page.clock.runFor(60_000);
  assert.equal(catalog.length, 5);
  for (const result of catalog) {
    await page.goto(`${origin}/replay/${result.caseId}/`);
    await checkResult(page, result);
  }
  assert.deepEqual(control.reads, []);
  console.log('Invalid ID and five catalog results made no remote requests');
  if (process.env.CASE_LAB_HISTORY !== undefined) await checkHistory(page, origin, control, process.env.CASE_LAB_HISTORY);
  else console.warn('Historical corpus unchecked. Set CASE_LAB_HISTORY for the phase gate.');
  assert.deepEqual(errors, []);
  const noScript = await browser.newPage({ javaScriptEnabled: false });
  await noScript.route('**/*', (route, request) => request.method() === 'GET' && new URL(request.url()).origin === origin
    ? route.continue() : route.abort());
  await noScript.goto(origin + '/');
  for (const { caseId } of catalog) {
    await noScript.locator(`a[href="/replay/${caseId}/"]`).first().click();
    await noScript.locator('details > summary').first().press('Enter');
    assert(await noScript.locator('details[open]').count());
    await noScript.goBack();
  }
  await noScript.goto(origin + '/result/?id=' + failures[0].requestId);
  assert(await noScript.locator(`main a[href="${workflow}"]`).first().isVisible());
  assert(await noScript.locator('main a[href="/"]').first().isVisible());
}

const root = await mkdtemp(join(tmpdir(), 'sutura-case-lab-browser-'));
const outDir = join(root, 'site');
console.log('Disposable Case Lab site', root);
try {
  const catalog = await replayCatalog();
  await buildSite({ outDir, release: loadRelease(), catalog, apiBase: '' });
  const server = createStaticServer(outDir);
  const port = await listen(server, 0);
  try {
    const origin = `http://127.0.0.1:${port}`;
    console.log('Loopback site', origin);
    const browser = await chromium.launch({ headless: true });
    try {
      console.log('Chromium', browser.version());
      await checkStarts(browser, origin);
      await checkSite(browser, origin, catalog);
    } finally { await browser.close(); }
  } finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
} finally { await rm(root, { force: true, recursive: true }); }
