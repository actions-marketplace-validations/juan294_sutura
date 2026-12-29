import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { closeRecordedWorker, startWorker, workerExecArgs } from './deps-triage-worker.mjs';

const image = 'sha256:' + '1'.repeat(64);
const id = '2'.repeat(64);
const branch = 'deps/triage-example';
const baseSha = 'a'.repeat(40);
const context = 'desktop-linux';

async function fixture(t, { localGit } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'sutura-worker-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const runDir = join(root, 'run-one');
  await mkdir(runDir, { mode: 0o700 });
  const seedBundle = join(runDir, 'seed.bundle');
  await writeFile(seedBundle, 'fixture seed');
  const args = { runId: 'run-one', runDir, role: 'engine', repo: { slug: 'example/project', env: { CI: 'true' } }, branch, baseSha, seedBundle, image };
  const receiptPath = join(runDir, 'worker-engine.json');
  const state = { commands: [], imageVolumes: null, instance: null, daemon: 'daemon-1', dependent: false, failStart: false };
  function launch(argv) {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin.resume();
    child.kill = () => { child.stdout.end(); child.stderr.end(); child.emit('close', null, 'SIGKILL'); return true; };
    state.commands.push(argv);
    const command = argv[0] === '--context' ? argv.slice(2) : argv;
    if (localGit && command[0] === 'exec' && command[command.indexOf('--workdir') + 1] === '/work/repo') {
      const [bin, ...args] = command.slice(command.indexOf(id) + 1);
      return spawn(bin, args, { cwd: localGit, stdio: 'pipe', env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    }
    const run = async () => {
      if (command[0] === 'context') return command[1] === 'show' ? context : 'unix:///var/run/docker.sock';
      if (command[0] === 'info') return state.daemon;
      if (command[0] === 'image') return JSON.stringify({ Id: image, Volumes: state.imageVolumes });
      if (command[0] === 'create') {
        const labels = {};
        for (const [i, arg] of command.entries()) if (arg === '--label') {
          const [k,v] = command[i+1].split('='); labels[k] = v;
        }
        const receipt = JSON.parse(await readFile(join(runDir, 'worker-' + labels['dev.sutura.deps-triage.role'] + '.json'), 'utf8'));
        assert.equal(receipt.state, 'allocating');
        state.instance = { Id: id, Name: '/' + command[command.indexOf('--name') + 1], Image: image,
          Labels: labels, User: '1000:1000', WorkingDir: '/work', Mounts: [], HostConfig: {
            Binds: null, VolumesFrom: null, PidMode: '', IpcMode: 'private', NetworkMode: 'none', Privileged: false,
            ReadonlyRootfs: true, CapAdd: null, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], Devices: [], Tmpfs: {
              '/home/node': 'uid=1000', '/work': 'uid=1000', '/tmp': 'size=256m'
            }
          } };
        return id;
      }
      if (command[0] === 'inspect') {
        if (!state.instance) throw new Error('Error: No such object: ' + command.at(-1));
        if (command.at(-1) === '3'.repeat(64)) return JSON.stringify({ NetworkMode: 'container:' + id, PidMode: '', IpcMode: '', VolumesFrom: [] });
        return JSON.stringify(state.instance);
      }
      if (command[0] === 'ps') return [id, ...(state.dependent ? ['3'.repeat(64)] : [])].join('\n');
      if (command[0] === 'start') {
        if (state.failStart) throw new Error('fixture start failed');
        return id;
      }
      if (command[0] === 'rm') { state.instance = null; return id; }
      if (command[0] === 'exec') {
        if (command.includes('expire-instance')) { state.instance = null; throw Error('Fixture container stopped'); }
        if (!state.instance) throw Error('Fixture container unavailable');
        if (command.includes('ordinary-failure')) throw Error('Package check failed');
        if (command.includes('hang')) return undefined;
        if (command.includes('test-nul')) return Buffer.from('one\0two\0');
        if (command.includes('bundle') && command.includes('create')) return Buffer.from([0, 0x80, 0xff, 10]);
        return '';
      }
      throw new Error('Unexpected Docker invocation ' + command.join(' '));
    };
    setImmediate(async () => {
      let result;
      let code = 0;
      try { result = await run(); }
      catch (error) { child.stderr.write(error.message); code = 1; result = ''; }
      if (result === undefined) return;
      child.stdout.end(result);
      child.stderr.end();
      child.emit('close', code, null);
    });
    return child;
  }
  return { args, state, launch, receiptPath, runDir };
}

test('creates a labelled offline disposable worker and records its identity before start', { timeout: 30000 }, async t => {
  const { args, state, launch, receiptPath, runDir } = await fixture(t);
  const worker = await startWorker(args, { launch });
  const create = state.commands.find(argv => argv.includes('create') && argv.includes('--name'));
  for (const flag of ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--user=1000:1000']) assert.ok(create.includes(flag), flag);
  assert.ok(!create.some(arg => arg.startsWith('PRISMA_ENGINES_MIRROR=')));
  assert.ok(create.includes('CI=true'));
  assert.ok(create.includes('HOME=/home/node'));
  assert.ok(create.includes('pnpm_config_registry=http://127.0.0.1:4873/'));
  assert.ok(create.includes('COREPACK_NPM_REGISTRY=http://127.0.0.1:4873/'));
  assert.ok(create.includes('npm_config_registry=http://127.0.0.1:4873/'));
  assert.ok(!create.some(arg => arg === '--privileged' || arg === '--mount' || arg === '-v' || arg.includes('docker.sock')));
  assert.equal((await stat(receiptPath)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(receiptPath, 'utf8')).id, id);
  const result = await worker.execute(['test-nul'], { cwd: '/work/repo' });
  assert.equal(result.stdout, 'one\0two\0');
  assert.equal(result.code, 0);
  const output = join(runDir, 'candidate.bundle');
  await worker.exportBundle(output);
  assert.deepEqual(await readFile(output), Buffer.from([0, 0x80, 0xff, 10]));
  await assert.rejects(worker.exportBundle(output), /exist/iu);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  await worker.close();
  assert.equal(JSON.parse(await readFile(receiptPath, 'utf8')).state, 'removed');
  await closeRecordedWorker(runDir, 'engine', { launch });
  assert.equal(state.commands.filter(argv => argv.includes('rm')).length, 1);
});

test('rejects mutable images and images with implicit volumes before allocation', { timeout: 30000 }, async t => {
  const { args, launch, state } = await fixture(t);
  await assert.rejects(startWorker({ ...args, image: 'node:latest' }, { launch }), /pinned|digest/iu);
  state.imageVolumes = { '/data': {} };
  await assert.rejects(startWorker(args, { launch }), /volume/iu);
  assert.equal(state.commands.some(argv => argv.includes('--name')), false);
});

test('timeout stops the entire owned container including descendants', { timeout: 30000 }, async t => {
  const { args, state, launch } = await fixture(t);
  const worker = await startWorker(args, { launch });
  const result = await worker.execute(['hang'], { timeoutMs: 10 });
  assert.equal(result.timedOut, true);
  assert.match(worker.failure, /timed out/);
  assert.equal(state.instance, null);
  await assert.rejects(worker.execute(['echo', 'later']), /closed|removed/iu);
});

test('teardown preserves a changed daemon, changed ownership, and namespace consumers', { timeout: 30000 }, async t => {
  const { args, state, launch, receiptPath } = await fixture(t);
  const worker = await startWorker(args, { launch });
  state.daemon = 'different';
  await assert.rejects(worker.close(), /daemon/iu);
  state.daemon = 'daemon-1';
  const labels = state.instance.Labels;
  state.instance.Labels = {};
  await assert.rejects(worker.close(), /ownership|identity/iu);
  state.instance.Labels = labels;
  state.dependent = true;
  await assert.rejects(worker.close(), /consumer/iu);
  assert.equal(JSON.parse(await readFile(receiptPath, 'utf8')).state, 'cleanup-failed');
  assert.equal(state.commands.filter(argv => argv.includes('rm')).length, 0);
  state.dependent = false;
  await worker.close();
  assert.equal(state.instance, null);
});

test('failed startup removes only the allocated identity, and an existing receipt is preserved', { timeout: 30000 }, async t => {
  const { args, launch, state, receiptPath } = await fixture(t);
  state.failStart = true;
  await assert.rejects(startWorker(args, { launch }), /fixture start failed/u);
  assert.equal(state.instance, null);
  assert.equal(JSON.parse(await readFile(receiptPath, 'utf8')).state, 'removed');
  await assert.rejects(startWorker(args, { launch }), /exist/iu);
});

test('bridge places literal argv after the fixed container id and confines cwd', () => {
  const argv = workerExecArgs({ id, context }, ['printf', '--env', 'VALUE'], { cwd: '/work/repo/path' });
  assert.deepEqual(argv.slice(argv.indexOf(id)), [id, 'printf', '--env', 'VALUE']);
  assert.throws(() => workerExecArgs({ id: 'name', context }, ['true']), /identity|ID/iu);
  assert.throws(() => workerExecArgs({ id, context: '--help' }, ['true']), /context/iu);
  assert.throws(() => workerExecArgs({ id, context }, ['true'], { cwd: '/work/repo/../..' }), /workdir|cwd/iu);
});

test('replacement verifiers have distinct owned receipts and accept only positive decimal suffixes', { timeout: 30000 }, async t => {
  const { args, launch, runDir } = await fixture(t);
  const worker = await startWorker({ ...args, role: 'verify-2' }, { launch });
  await worker.close();
  assert.equal(JSON.parse(await readFile(join(runDir, 'worker-verify-2.json'), 'utf8')).state, 'removed');
  await assert.rejects(startWorker({ ...args, role: 'verify-../1' }, { launch }), /role/iu);
});

test('rejects user overrides for pnpm and Corepack registry configuration before allocation', { timeout: 30000 }, async t => {
  const { args, launch, state } = await fixture(t);
  for (const key of ['PNPM_CONFIG_REGISTRY', 'pnpm_config_registry', 'COREPACK_NPM_REGISTRY','PRISMA_ENGINES_MIRROR','PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING']) {
    await assert.rejects(startWorker({ ...args, repo: { ...args.repo, env: { [key]: 'https://example.invalid' } } }, { launch }), /environment/iu);
  }
  assert.equal(state.commands.length, 0);
});

test('worker Git presents the configured GitHub project with a disabled push URL', { timeout: 30000 }, async t => {
  const localGit = await mkdtemp(join(tmpdir(), 'sutura-worker-origin-'));
  t.after(() => rm(localGit, { force: true, recursive: true }));
  execFileSync('git', ['init', '-q', localGit]);
  const { args, launch } = await fixture(t, { localGit });
  const worker = await startWorker({ ...args, repo: { ...args.repo, slug: 'Example/with.dots-and_underscores', checkout: '/unavailable/private-checkout' } }, { launch });
  try {
    assert.equal((await worker.execute(['git', 'remote', 'get-url', 'origin'])).stdout.trim(), 'https://github.com/Example/with.dots-and_underscores.git');
    assert.equal((await worker.execute(['git', 'remote', 'get-url', '--push', 'origin'])).stdout.trim(), 'no_push://disabled');
  } finally { await worker.close(); }
});

test('rejects malformed repository slugs before starting Docker', { timeout: 30000 }, async t => {
  const { args, launch, state } = await fixture(t);
  for (const slug of ['other.example/project', 'owner/..', 'owner/project?x=1', 'user:pass@github.com/owner/project']) {
    await assert.rejects(startWorker({ ...args, repo: { ...args.repo, slug } }, { launch }), /slug/iu);
  }
  assert.equal(state.commands.length, 0);
});

test('Docker process loss differs from a nonzero command exit in a running worker', async t => {
  const { args, launch } = await fixture(t);
  const worker = await startWorker(args,{launch});
  const ordinary = await worker.execute(['ordinary-failure']);
  assert.equal(ordinary.code,1);
  assert.equal(worker.failure,undefined);
  await assert.rejects(worker.execute(['expire-instance']),/worker unavailable/i);
  assert.match(worker.failure,/unavailable/i);
});

test('opt-in mirror and pnpm binaries stay inside the worker', async t => {
  const {args,state,launch} = await fixture(t);
  const worker = await startWorker({...args,repo:{...args.repo,prismaEngineDownloads:true,install:['pnpm','install']}},{launch});
  try {
    const argv = state.commands.find(argv=>argv.includes('create'));
    assert.ok(argv.includes('PRISMA_ENGINES_MIRROR=http://127.0.0.1:4873/prisma'));
    assert.ok(argv.includes('PATH=/usr/local/bin:/usr/bin:/bin:/work/.pnpm-tools/bin'));
    assert.ok(argv.includes('pnpm_config_store_dir=/work/.pnpm-store'));
    assert.ok(argv.includes('--network=none'));
  } finally { await worker.close(); }
});
