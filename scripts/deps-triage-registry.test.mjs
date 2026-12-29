import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { request } from 'node:http';
import test from 'node:test';
import { openRegistryBridge } from './deps-triage-registry.mjs';

const options = { timeout: 30_000 };

function worker(argv) {
  return spawn(process.execPath, argv.slice(1), { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
}

function raw(url, path, method = 'GET', headers = {}, body) {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request({ hostname, port, path, method, headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('forwards only fixed-origin credential-free reads and points published tarballs at loopback', options, async t => {
  const lookups = [];
  const tarball = 'https://registry.npmjs.org/@scope/pkg/-/pkg-1.0.0.tgz';
  const fetchImpl = async (url, opts) => {
    lookups.push({ url: String(url), opts });
    if (opts.method === 'HEAD') return new Response(null);
    if (String(url) === tarball) return new Response('tarball bytes');
    return Response.json({ name: '@scope/pkg', versions: { '1.0.0': { name: '@scope/pkg', dist: { tarball, integrity: 'fixture' } } } });
  };
  const close = await openRegistryBridge(worker, { port: 0, fetchImpl });
  t.after(close);
  const registry = close.url;
  const response = await raw(registry, '/@scope%2fpkg', 'GET', { authorization: 'Bearer fixture', cookie: 'fixture=true', 'user-agent': 'pnpm/11.22 fixture' });
  assert.equal(response.status, 200);
  const dist = JSON.parse(response.body).versions['1.0.0'].dist;
  assert.equal(new URL(dist.tarball).origin, new URL(registry).origin);
  assert.equal(dist.integrity, 'fixture');
  assert.equal((await raw(registry, new URL(dist.tarball).pathname)).body, 'tarball bytes');
  assert.equal((await raw(registry, '/@scope%2fpkg', 'HEAD')).body, '');
  assert.equal(lookups.length, 3);
  assert.ok(lookups.every(({ url, opts }) => new URL(url).origin === 'https://registry.npmjs.org' &&
    opts.redirect === 'error' && opts.credentials === 'omit' && !new Headers(opts.headers).has('authorization') && !new Headers(opts.headers).has('cookie')));
  await close();
  await assert.rejects(raw(registry, '/pkg'));
});

test('rejects unauthorized methods, targets, encoded traversal and foreign tarballs', options, async t => {
  const lookups = [];
  const fetchImpl = async url => {
    lookups.push(String(url));
    return Response.json({ name: 'pkg', versions: { '1.0.0': { dist: { tarball: 'https://elsewhere.test/pkg/-/pkg-1.0.0.tgz' } } } });
  };
  const close = await openRegistryBridge(worker, { port: 0, fetchImpl });
  t.after(close);
  for (const [path, method] of [['/pkg','POST'], ['//example.test/pkg','GET'], ['https://example.test/x','GET'], ['/pkg?token=x','GET'], ['/-/whoami','GET'], ['/%2e%2e%2fother','GET'], ['/pkg/-/other-1.0.0.tgz','GET']]) {
    const response = await raw(close.url, path, method);
    assert.ok(response.status >= 400, path + ' gave ' + response.status);
  }
  assert.equal(lookups.length, 0);
  assert.equal((await raw(close.url, '/pkg')).status, 502);
  assert.equal(lookups.length, 1);
});

test('aborts inflight fetches, enforces response limits and cleans up on malformed worker frames', options, async t => {
  let signal;
  let received;
  const started = new Promise(resolve => { received = resolve; });
  const fetchImpl = async (url, opts) => {
    if (String(url).endsWith('/large')) return new Response('x'.repeat(1025));
    signal = opts.signal;
    received();
    return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }));
  };
  const close = await openRegistryBridge(worker, { port: 0, fetchImpl, maxMetadataBytes: 1024 });
  t.after(close);
  assert.equal((await raw(close.url, '/large')).status, 502);
  const pending = raw(close.url, '/pending').catch(() => undefined);
  await started;
  await close();
  assert.ok(signal.aborted);
  await pending;
  let malicious;
  const badWorker = () => {
    malicious = spawn(process.execPath, ['-e', 'process.stdout.write("x".repeat(9000));setInterval(()=>{},10000)'], { stdio: ['pipe', 'pipe', 'pipe'] });
    return malicious;
  };
  await assert.rejects(openRegistryBridge(badWorker), /frame|protocol/i);
  assert.ok(malicious.exitCode !== null || malicious.signalCode !== null);
});

test('npm and pnpm install from loopback and produce portable lockfiles', options, async t => {
  const exec = promisify(execFile);
  const root = await mkdtemp(join(tmpdir(), 'sutura-registry-clients-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const name = 'sutura-registry-probe';
  const version = '1.0.0';
  await mkdir(join(root, 'package'));
  await writeFile(join(root, 'package', 'package.json'), JSON.stringify({ name, version }));
  await exec('tar', ['-czf', 'fixture.tgz', 'package'], { cwd: root });
  const tarball = await readFile(join(root, 'fixture.tgz'));
  const published = 'https://registry.npmjs.org/' + name + '/-/' + name + '-' + version + '.tgz';
  const dist = { tarball: published, integrity: 'sha512-' + createHash('sha512').update(tarball).digest('base64') };
  const doc = { name, 'dist-tags': { latest: version }, time: { [version]: '2020-01-01T00:00:00Z' }, versions: { [version]: { name, version, dist } } };
  const calls = [];
  const close = await openRegistryBridge(worker, {
    port: 0,
    fetchImpl: async url => {
      calls.push(String(url));
      if (url === published) return new Response(tarball);
      if (url === 'https://registry.npmjs.org/' + name) return Response.json(doc);
      return new Response(null, { status: 404 });
    }
  });
  t.after(close);
  const { packageManager } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
  for (const client of ['npm', 'pnpm']) {
    const cwd = join(root, client);
    await mkdir(cwd);
    await writeFile(join(cwd, 'package.json'), JSON.stringify({ name: 'fixture-app', version, dependencies: { [name]: version }, packageManager }));
    const env = {
      PATH: process.env.PATH, CI: 'true', HOME: cwd, COREPACK_ENABLE_NETWORK: '0',
      COREPACK_HOME: process.env.COREPACK_HOME || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'node', 'corepack'),
      npm_config_registry: close.url, pnpm_config_registry: close.url, npm_config_replace_registry_host: 'always', npm_config_userconfig: '/dev/null',
      npm_config_cache: join(cwd, 'cache'), npm_config_fetch_retries: '0', npm_config_audit: 'false', npm_config_fund: 'false',
      NO_PROXY: '127.0.0.1', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1'
    };
    calls.length = 0;
    await exec(client, ['install', '--ignore-scripts'], { cwd, env, timeout: 15_000 });
    const installed = JSON.parse(await readFile(join(cwd, 'node_modules', name, 'package.json')));
    assert.equal(installed.version, version);
    assert.deepEqual(calls, ['https://registry.npmjs.org/' + name, published]);
    const lock = await readFile(join(cwd, client === 'npm' ? 'package-lock.json' : 'pnpm-lock.yaml'), 'utf8');
    assert.ok(!lock.includes('127.0.0.1'), client + ' saved the transient registry in the lockfile');
    if (client === 'npm') assert.equal(JSON.parse(lock).packages['node_modules/' + name].resolved, published);
  }
});

test('only opt-in workers can read the pinned Prisma platform engine and its two checksums', options, async t => {
  const prefix = '/all_commits/' + 'a1'.repeat(20) + '/linux-arm64-openssl-3.0.x/schema-engine';
  const upstream = 'https://binaries.prisma.sh';
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({url,opts});
    return new Response(opts.method === 'HEAD' ? null : 'fixture bytes');
  };
  const closed = await openRegistryBridge(worker, { port:0, fetchImpl });
  t.after(closed);
  assert.equal((await raw(closed.url, '/prisma' + prefix + '.gz')).status,400);
  const enabled = await openRegistryBridge(worker, { port:0, fetchImpl, prismaEngineDownloads:true });
  t.after(enabled);
  for (const suffix of ['.gz','.gz.sha256','.sha256']) {
    const path = prefix + suffix;
    const result = await raw(enabled.url,'/prisma' + path);
    assert.equal(result.status,200);
    assert.equal(result.body,'fixture bytes');
    assert.equal(calls.at(-1).url,upstream + path);
  }
  assert.equal((await raw(enabled.url,'/prisma' + prefix + '.gz','HEAD')).body,'');
  assert.equal(calls.at(-1).opts.method,'HEAD');
  for (const {opts} of calls) {
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.body,undefined);
    assert.equal(new Headers(opts.headers).has('authorization'),false);
    assert.equal(new Headers(opts.headers).has('cookie'),false);
  }
  const route = '/prisma' + prefix + '.gz';
  for (const [path,method,headers,body] of [
    [route + '?x=y'], [route + '#part'], [route + '.sig'], [route.replace('all_commits','latest')], [route + '/..'],
    [route.replace('linux-arm64-openssl-3.0.x','darwin')], [route.replace('schema-engine','other')],
    [route.replace('a1','A1')], [route.replace('a1','')], [route.replace('all_commits','%61ll_commits')],
    ['/prisma/https://elsewhere.test' + prefix + '.gz'], [route,'POST'], [route,'GET',{'content-length':'1'},'x'],
    [route,'GET',{authorization:'Bearer fixture'}], [route,'HEAD',{cookie:'fixture=1'}],
  ]) assert.equal((await raw(enabled.url,path,method,headers,body)).status,400,path);
  assert.equal(calls.length,4);
});

test('Prisma upstream redirects and oversized downloads fail closed', options, async t => {
  const path = '/prisma/all_commits/' + 'a'.repeat(40) + '/linux-arm64-openssl-3.0.x/schema-engine';
  let response = new Response(null,{status:302,headers:{location:'https://other.invalid/file'}});
  const close = await openRegistryBridge(worker,{port:0,prismaEngineDownloads:true,fetchImpl:async () => response});
  t.after(close);
  assert.equal((await raw(close.url,path + '.gz')).status,502);
  response = new Response('body',{headers:{'content-length':String(129 * 1024 ** 2)}});
  assert.equal((await raw(close.url,path + '.gz')).status,502);
  response = new Response('X'.repeat(1025),{headers:{'content-length':'1025'}});
  assert.equal((await raw(close.url,path + '.gz.sha256')).status,502);
  response = new Response('X'.repeat(1025));
  await assert.rejects(raw(close.url,path + '.sha256'), /aborted|socket hang up|reset/i);
});

test('pnpm receives publish dates when it requests full package metadata', options, async t => {
  const full = {time:{'1.0.0':'2026-04-04T00:00:00Z'}};
  const calls = [];
  const close = await openRegistryBridge(worker, {port:0,fetchImpl:async (_url,opts)=>{
    const accept = new Headers(opts.headers).get('accept');
    calls.push(accept);
    return Response.json({name:'fixture',versions:{'1.0.0':{dist:{tarball:'https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz'}}},
      ...(accept === 'application/json' ? full : {})});
  }});
  t.after(close);
  const headers = {'user-agent':'pnpm/11.28.6','accept':'application/json; q=1.0, */*'};
  const result = await raw(close.url,'/fixture','GET',headers);
  assert.deepEqual(JSON.parse(result.body).time,full.time);
  await raw(close.url,'/fixture','GET',{...headers,accept:'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*'});
  assert.deepEqual(calls,['application/json','application/vnd.npm.install-v1+json']);
});

test('full pnpm metadata for packages with large release histories has a bounded allowance', options, async t => {
  const mib = 1024 ** 2;
  let bytes = 17 * mib;
  const close = await openRegistryBridge(worker, {port:0, fetchImpl:async url => {
    const name = decodeURIComponent(new URL(url).pathname.slice(1));
    const json = JSON.stringify({name, versions:{}});
    return new Response(json.padEnd(bytes), {headers:{'content-length':String(bytes)}});
  }});
  t.after(close);
  const headers = {'user-agent':'pnpm/11', accept:'application/json'};
  for (const name of ['playwright','playwright-core','@typescript-eslint/typescript-estree','@typescript-eslint/eslint-plugin']) {
    assert.equal((await raw(close.url,'/' + name.replaceAll('/', '%2F'),'GET',headers)).status,200,name);
  }
  assert.equal((await raw(close.url,'/another','GET',headers)).status,502);
  assert.equal((await raw(close.url,'/playwright','GET',{accept:'application/json'})).status,502);
  assert.equal((await raw(close.url,'/playwright','GET',{'user-agent':'pnpm/11'})).status,502);
  bytes = 32 * mib + 1;
  assert.equal((await raw(close.url,'/playwright-core','GET',headers)).status,502);
});
