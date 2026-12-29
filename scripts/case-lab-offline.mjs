// Run after building Case Lab. Set CASE_LAB_AUDIT to a built audit checkout for cold-page pairs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createCompleteReplayBundleForTest } from '../packages/core/dist/index.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import { widths } from './case-lab-widths.mjs';
import { chromium } from 'playwright';
import * as lab from '../packages/case-lab/dist/index.js';

const python = 'replay/python-repair/';
const id = 'cl-1797769967564-c5336c9b';
const result = 'result/?id=' + id;
const root = await mkdtemp(join(tmpdir(), 'sutura-offline-'));
const release = lab.loadRelease();
const { siteUrl, ...identifiers } = lab.loadSiteConfig(lab.SITE_CONFIG_FILE);
const mime = { '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.js': 'text/javascript' };
const now = () => new Date('2026-12-26T00:00:00Z');

async function build(name, siteRoot = '/', options = {}, source = lab) {
  const outDir = join(root, name);
  const catalog = await source.replayCatalog({ now });
  const files = await source.buildSite({ outDir, catalog, siteRoot, release, siteUrl, apiBase: '', ...options });
  const assets = new Map();
  for (const file of files) {
    const type = mime[extname(file)];
    if (!type) continue;
    const url = siteRoot + relative(outDir, file).replace(/index\.html$/u, '');
    assets.set(url, { type, body: gzipSync(await readFile(file)) });
  }
  console.log(name, 'gzip', Object.fromEntries([...assets].map(([key, value]) => [key, value.body.length])));
  return assets;
}

const state = { requests: [], delay: 0 };
async function serve(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname;
  state.requests.push([req.method, req.url]);
  if (path.endsWith('/api/health') || path.endsWith('/api/dispatch')) {
    res.writeHead(path.endsWith('/dispatch') ? 403 : 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    if (path.endsWith('/dispatch')) return res.end(JSON.stringify({ state: 'refused', error: 'throttled', retryAfterSeconds: 120 }));
    return res.end(JSON.stringify({ enabled: state.enabled ?? true }));
  }
  if (path.endsWith('/_vercel/insights/script.js')) await sleep(state.delay);
  const asset = state.assets.get(path);
  if (!asset || state.refuse === path) return res.writeHead(404).end();
  res.writeHead(200, {
    'Content-Type': asset.type, 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=0, must-revalidate',
    ...(path.endsWith('/result/') ? { 'X-Robots-Tag': 'noindex' } : {}),
  });
  if (state.corrupt === path) {
    const changed = gunzipSync(asset.body);
    changed[0] ^= 1;
    return res.end(gzipSync(changed));
  }
  res.end(asset.body);
}

async function offline(browser, origin, siteRoot) {
  const context = await browser.newContext();
  context.setDefaultTimeout(7500);
  const page = await context.newPage();
  const base = origin + siteRoot;
  const writes = [];
  context.on('request', request => { if (request.method() === 'POST') writes.push(request.url()); });
  const start = state.requests.length;
  await page.goto(base);
  await ready(page);
  const initial = state.requests.slice(start).map(([, path]) => path);
  const health = initial.indexOf('/api/health');
  assert(health >= 0 && health < initial.indexOf(siteRoot + 'sw.js'), initial.join(' '));
  console.log('install', initial);
  await page.goto(base + python);
  await context.setOffline(true);
  await page.reload();
  await ready(page);
  await page.locator('details > summary').first().press('Enter');
  assert(await page.locator('details[open]').count());
  for (const path of ['privacy/', 'about/', ...lab.CASE_LAB_CASE_IDS.map(caseId => `replay/${caseId}/`), result, '']) {
    const tab = await context.newPage();
    const response = await tab.goto(base + path);
    assert(response.fromServiceWorker(), path);
    assert.equal(tab.url(), base + path);
    await ready(tab);
    if (path.startsWith('replay/')) {
      const mode = siteRoot !== '/' && path.includes('flaky-failure') ? 'replay' : 'recorded';
      assert(await tab.locator('.badge-mode-' + mode).first().isVisible(), path);
    }
    if (path === result) {
      assert.equal(response.headers()['x-robots-tag'], 'noindex');
      assert((await tab.locator('main').textContent()).includes(id));
    }
    await tab.reload();
    await ready(tab);
    await tab.close();
  }
  await page.goto(base);
  await page.locator('#check-connection').click();
  await widths(page, 'offline');
  assert.equal(await page.locator('.button-live:enabled').count(), 0);
  for (const path of ['case-lab.js?extra', 'about/?extra', 'api/health', 'catalog.json', '_vercel/insights/script.js']) {
    assert(await page.evaluate(url => fetch(url).then(() => false, () => true), base + path), path);
  }
  await inventory(page, base);
  assert.deepEqual(writes, []);
  const live = await context.newPage();
  await live.goto(base + result);
  await live.locator('#live-status').filter({ hasText: 'could not be reached' }).waitFor();
  await widths(live, 'offline live result');
  const next = live.waitForRequest(request => request.method() === 'GET' && request.url().endsWith('/results/' + id + '.json'));
  await context.setOffline(false);
  await next;
  assert.equal(live.url(), base + result);
  await live.close();
  await page.locator('.button-live:enabled').first().waitFor();
  assert.equal(await page.locator('.button-live:enabled').count(), 5);
  state.enabled = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('#live-status').filter({ hasText: /disabled/i }).waitFor();
  assert.equal(await page.locator('.button-live:enabled').count(), 0);
  await widths(page, 'disabled');
  state.enabled = true;
  const beforeFlap = state.requests.length;
  await page.evaluate(() => { for (let i = 0; i < 4; i++) window.dispatchEvent(new Event('online')); });
  await page.locator('.button-live:enabled').first().waitFor();
  assert.deepEqual(writes, []);
  const restored = state.requests.slice(beforeFlap).map(([, path]) => path);
  assert.equal(restored.filter(path => path === '/api/health').length, 1, restored.join(' '));
  assert(!restored.includes(siteRoot + 'sw.js'), 'Reconnect should check local availability without forcing worker updates');
  await page.locator('.button-live').first().click();
  await page.locator('#live-status').filter({ hasText: 'Try again in about' }).waitFor();
  await widths(page, 'cooldown');
  assert.deepEqual(writes, [origin + '/api/dispatch']);
  await context.close();
}

async function run(browser, origin) {
  state.assets = await build('current', '/', { identifiers });
  const current = state.assets;
  for (const choice of ['denied', 'granted', 'blocked']) await consent(browser, origin, choice);
  await offline(browser, origin, '/');
  await resilience(browser, origin, current);
  const catalog = await lab.replayCatalog({ now });
  const fixture = {
    schemaVersion: 'sutura-case-lab-replay-fixture-v1', release, demoSha: 'b'.repeat(40),
    capturedRunUrl: 'https://github.com/juan294/sutura-demo/actions/runs/33949921397',
    bundle: { ...await createCompleteReplayBundleForTest(), actionSha: release.actionSha },
  };
  catalog[catalog.findIndex(item => item.caseId === 'flaky-failure')] = await lab.replayedResult(lab.caseLabCase('flaky-failure'), fixture, {
    release, now, fixtureSha256: createHash('sha256').update(JSON.stringify(fixture)).digest('hex'),
  });
  state.assets = await build('nested', '/lab/', { catalog });
  await offline(browser, origin, '/lab/');
  state.assets = current;
  await timing(browser, origin);
}

const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

async function load(browser, url, slow) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    if (slow) {
      const session = await page.context().newCDPSession(page);
      await session.send('Network.enable');
      await session.send('Network.setCacheDisabled', { cacheDisabled: true });
      await session.send('Network.emulateNetworkConditions', {
        offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 20_000,
      });
      await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    }
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('.button-live:enabled')) {
          performance.mark('enabled');
          observer.disconnect();
        }
      });
      observer.observe(document, { subtree: true, childList: true, attributes: true });
    });
    await page.goto(url);
    await page.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length);
    if (new URL(url).pathname === '/') await page.locator('.button-live:enabled').first().waitFor();
    if (url.endsWith(result)) await page.waitForFunction(() => performance.getEntriesByType('resource').some(r => r.name.includes('raw.githubusercontent.com')));
    return await page.evaluate(() => ({
      paint: performance.getEntriesByName('first-contentful-paint')[0].startTime,
      enabled: performance.getEntriesByName('enabled')[0]?.startTime,
      load: performance.getEntriesByType('navigation')[0].loadEventEnd,
      insights: performance.getEntriesByType('resource').find(r => r.name.endsWith('/_vercel/insights/script.js'))?.duration,
      read: performance.getEntriesByType('resource').find(r => r.name.includes('raw.githubusercontent.com') || r.name.endsWith('/api/health'))?.startTime,
    }));
  } finally { await page.close(); }
}

async function timing(browser, origin) {
  const candidate = state.assets;
  const audit = process.env.CASE_LAB_AUDIT;
  const control = audit && await build('audit', '/', { identifiers }, await import(resolve(audit, 'packages/case-lab/dist/index.js')));
  const failures = [];
  for (const [path, slow, milestones] of [
    ['', false, ['read']], [result, false, ['read']], ['', true, ['paint', 'enabled']], [python, true, ['paint', 'load']],
  ]) {
    if (slow && !control) continue;
    const samples = [[], []];
    for (let pair = 0; pair < (slow ? 5 : 3); pair++) {
      for (const i of (pair % 2 ? [1, 0] : [0, 1])) {
        state.assets = slow && i === 0 ? control : candidate;
        state.delay = slow ? 0 : i * 1200;
        const sample = await load(browser, origin + '/' + path, slow);
        assert(sample.insights >= state.delay - 2, `Expected Insights hold of ${state.delay}ms, got ${sample.insights}`);
        samples[i].push(sample);
      }
    }
    console.log(path || 'home', slow ? 'throttled' : 'Insights', JSON.stringify(samples));
    for (const key of milestones) {
      const [a, b] = samples.map(runs => median(runs.map(run => run[key])));
      const label = `${path || 'home'} ${key}: ${a} vs ${b} ms`;
      console.log(label);
      if (slow) {
        if (!(b <= a * 1.1)) failures.push(label);
      } else {
        const extra = median(samples[1].map((run, i) => run.read - samples[0][i].read));
        console.log('paired delay', extra);
        if (!(extra <= 150)) failures.push(label);
      }
    }
  }
  state.delay = 0;
  state.assets = candidate;
  assert.deepEqual(failures, []);
}


const ready = (page, version = release.version) => page.locator('#offline-status')
  .filter({ hasText: 'Saved for offline reading. Release ' + version }).waitFor({ timeout: 8000 });
const unavailable = page => page.locator('#offline-status')
  .filter({ hasText: 'Pages could not be saved' }).waitFor({ timeout: 8000 });

async function inventory(page, base) {
  const keys = await page.evaluate(async () => Promise.all((await caches.keys()).map(async name => {
    const cache = await caches.open(name);
    return [name, (await cache.keys()).map(request => request.method + ' ' + request.url).sort()];
  })));
  const expected = ['', 'about/', 'privacy/', 'result/', 'favicon.svg', 'case-lab.css', 'case-lab.js', 'offline.js',
    ...lab.CASE_LAB_CASE_IDS.map(caseId => `replay/${caseId}/`)];
  assert.equal(keys.length, 1, JSON.stringify(keys));
  assert.deepEqual(keys[0][1], expected.map(path => 'GET ' + base + path).sort());
  console.log('inventory', keys);
  assert.match(await page.locator('#offline-status').innerText(), /\d{4}-\d\d-\d\dT/u);
  return keys[0][0];
}

async function consent(browser, origin, choice) {
  const context = await browser.newContext();
  if (choice === 'blocked') await context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Denied', 'SecurityError'); } });
  });
  const page = await context.newPage();
  await page.goto(origin + '/' + python);
  await page.setViewportSize({ width: 320, height: 844 });
  await ready(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const covered = await page.locator('.site-footer a, #offline-status').evaluateAll(nodes => nodes.filter(node => {
    const { x, y, width, height } = node.getClientRects()[0];
    return !node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }).map(node => node.textContent));
  assert.deepEqual(covered, [], 'Consent banner obscures the footer');
  await page.getByRole('button', { name: choice === 'denied' ? 'Decline' : 'Accept' }).click();
  await ready(page);
  await context.setOffline(true);
  await page.goto(origin + '/privacy/');
  await ready(page);
  assert.equal(await page.locator('.consent').count(), Number(choice === 'blocked'));
  if (choice !== 'blocked') assert.equal(await page.evaluate(() => localStorage.getItem('sutura-consent')), choice);
  await inventory(page, origin + '/');
  await context.close();
}

async function resilience(browser, origin, current) {
  const base = origin + '/';
  for (const fault of ['refuse', 'corrupt', 'quota']) {
    const page = await browser.newPage();
    if (fault === 'quota') {
      const session = await page.context().newCDPSession(page);
      await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1 });
    } else state[fault] = '/privacy/';
    await page.goto(base);
    await unavailable(page);
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
    assert.equal(await page.locator('.case-card').count(), 5);
    console.log('online fallback', fault);
    if (fault !== 'quota') {
      delete state[fault];
      await page.reload();
      await ready(page);
    }
    await page.close();
  }
  const context = await browser.newContext();
  context.setDefaultTimeout(10_000);
  const a = await context.newPage();
  const b = await context.newPage();
  await a.goto(base);
  await ready(a);
  await a.reload();
  await b.goto(base + python);
  await ready(b);
  const old = await inventory(a, base);
  const update = await build('replacement', '/', { release: { ...release, version: '0.5.99' } });
  for (const [next, version, previous] of [[update, '0.5.99', release.version], [current, release.version, '0.5.99']]) {
    const open = context.pages();
    state.assets = next;
    const [active] = open;
    if (next === update) {
      state.corrupt = '/privacy/';
      await active.evaluate(async () => {
        const registration = await navigator.serviceWorker.ready;
        await registration.update();
        const worker = registration.installing;
        if (worker) await new Promise(resolveDone => worker.onstatechange = resolveDone);
      });
      delete state.corrupt;
      assert.equal(await inventory(active, base), old);
    }
    await active.evaluate(async () => (await navigator.serviceWorker.ready).update().then(() => undefined));
    await active.waitForFunction(async () => Boolean((await navigator.serviceWorker.ready).waiting));
    for (const page of open) {
      await page.reload();
      await ready(page, previous);
    }
    const clean = await context.newPage();
    const client = await context.newCDPSession(clean);
    // Navigation immediately after the last close can still attach to the outgoing worker.
    const activated = new Promise((done, reject) => {
      const timeout = setTimeout(() => reject(new Error('Waiting worker never activated')), 10_000);
      let waiting;
      client.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
        for (const worker of versions) {
          if (worker.status === 'installed') waiting = worker.versionId;
          if (worker.status === 'activated' && worker.versionId === waiting) {
            clearTimeout(timeout);
            done(worker.versionId);
          }
        }
      });
    });
    await client.send('ServiceWorker.enable');
    for (const page of open) await page.close();
    console.log('activated', await activated);

    await client.detach();
    await clean.goto(base);
    await ready(clean, version).catch(async error => {
      console.log(await clean.locator('#offline-status').innerText(), await clean.evaluate(async () => [!!(await navigator.serviceWorker.ready).waiting, await caches.keys()]));
      throw error;
    });
    const key = await inventory(clean, base);
    assert.equal(key === old, next === current);
  }
  const [page] = context.pages();
  await page.evaluate(async () => (await caches.open((await caches.keys())[0])).delete('/privacy/'));
  await context.setOffline(true);
  await page.reload();
  await unavailable(page);
  await context.setOffline(false);
  await page.goto(base + 'privacy/');
  await ready(page);
  assert(await page.locator('h1').isVisible());
  const session = await context.newCDPSession(page);
  await session.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' });
  await page.close();
  const recovery = await context.newPage();
  await recovery.goto(base);
  await ready(recovery);
  await inventory(recovery, base);
  await context.close();
}

try {
  const server = createServer(serve);
  const port = await lab.listen(server, 0);
  try {
    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    try {
      console.log(root, 'port', port, 'Chromium', browser.version());
      await run(browser, `http://127.0.0.1:${port}`);
    } finally { await browser.close(); }
  } finally { await new Promise(resolveClose => server.close(resolveClose)); }
} finally { await rm(root, { force: true, recursive: true }); }
