import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLedger } from './deps-triage-ledger.mjs';
import { reconcileInterrupted, reconcileRunWorkers } from './deps-triage-recovery.mjs';

const repository = 'example/project';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'sutura-deps-recovery-'));
  const ledger = createLedger(join(root, 'state'));
  const release = await ledger.lock();
  t.after(async () => { try { await release(); } finally { await rm(root, { force: true, recursive: true }); } });
  const create = () => ledger.createRun({ repository, updates: [] });
  return { root, ledger, create };
}

async function workerReceipt(ledger, run, role) {
  const runDir = ledger.runDir(run.runId);
  const label = 'dev.sutura.deps-triage';
  const labels = { [label + '.run']: run.runId, [label + '.role']: role, [label + '.token']: randomUUID() };
  const entry = { runId: run.runId, runDir, role, repository, class: 'disposable', workdir: '/work/repo',
    name: 'sutura-deps-' + role + '-' + run.runId, context: 'test', daemon: 'local-daemon',
    endpoint: 'unix:///fixture.sock', imageId: 'sha256:' + '8'.repeat(64), id: '9'.repeat(64), labels, state: 'cleanup-failed' };
  const path = join(runDir, 'worker-' + role + '.json');
  await writeFile(path, JSON.stringify(entry), { mode: 0o600 });
  return { path, entry };
}

// Only the external docker CLI is simulated. The actual ownership and consumer
// checks, receipt writes and ledger recovery run for every case.
function docker(entry, mode) {
  const commands = [];
  let exists = mode !== 'absent';
  function launch(argv) {
    const [contextFlag, context, verb, ...args] = argv;
    assert.equal(contextFlag, '--context');
    assert.equal(context, 'test');
    commands.push(verb);
    let output = '';
    let code = 0;
    if (verb === 'context') output = entry.endpoint;
    else if (verb === 'info') output = entry.daemon;
    else if (verb === 'ps') output = entry.id + (mode === 'consumer' ? '\n' + '1'.repeat(64) : '');
    else if (verb === 'rm') { assert.equal(args.at(-1), entry.id); exists = false; }
    else if (verb === 'inspect' && args.at(-1) === '1'.repeat(64)) output = JSON.stringify({ NetworkMode: 'container:' + entry.id });
    else if (verb === 'inspect' && exists) output = JSON.stringify({ Id: entry.id, Name: '/' + entry.name, Image: entry.imageId,
      Labels: mode === 'wrong-label' ? {} : entry.labels, User: '1000:1000', WorkingDir: '/work', Mounts: [], HostConfig: {
        NetworkMode: 'none', Privileged: false, ReadonlyRootfs: true, IpcMode: 'private', CapDrop: ['ALL'],
        SecurityOpt: ['no-new-privileges'], Tmpfs: { '/work': 'rw', '/tmp': 'rw', '/home/node': 'rw' } } });
    else if (verb === 'inspect') { output = 'No such object: ' + args.at(-1); code = 1; }
    else throw new Error('Unexpected verb: ' + verb);
    const script = 'process[process.argv[1]].write(process.argv[2]);process.exitCode=Number(process.argv[3])';
    return spawn(process.execPath, ['-e', script, code ? 'stderr' : 'stdout', output, String(code)], { stdio: 'pipe' });
  }
  return { commands, launch };
}

test('interrupted runs without receipts retain no worker; a terminal reconciliation is repeatable', async t => {
  const { ledger, create } = await fixture(t);
  const run = await create();
  await reconcileInterrupted(ledger);
  const final = await ledger.getRun(run.runId);
  assert.equal(final.state, 'interrupted');
  assert.equal(final.recovery.status, 'ok');
  assert.deepEqual(final.recovery.workers, []);
  const again = await reconcileRunWorkers(ledger, run);
  assert.deepEqual(again, final.recovery);
});

test('retries failed cleanup and verifies absence for interrupted and replacement workers', { timeout: 30000 }, async t => {
  const { ledger, create } = await fixture(t);
  for (const [mode, role] of [['owned', 'engine'], ['absent', 'verify-2']]) {
    const run = await create();
    const { entry, path } = await workerReceipt(ledger, run, role);
    const { commands, launch } = docker(entry, mode);
    await reconcileInterrupted(ledger, { launch });
    const final = await ledger.getRun(run.runId);
    assert.equal(final.state, 'interrupted');
    assert.equal(final.recovery.workers[0].status, 'removed');
    assert.equal(final.recovery.workers[0].role, role);
    assert.equal(final.recovery.workers[0].id, entry.id);
    assert.equal(JSON.parse(await readFile(path, 'utf8')).state, 'removed');
    assert.equal(commands.includes('rm'), mode === 'owned');
  }
});

test('unverified ownership and a surviving consumer are retained and block; retry rechecks the owner', { timeout: 30000 }, async t => {
  const { ledger, create } = await fixture(t);
  for (const mode of ['wrong-label', 'consumer']) {
    const run = await create();
    const { entry } = await workerReceipt(ledger, run, 'verify');
    const { commands, launch } = docker(entry, mode);
    await assert.rejects(reconcileInterrupted(ledger, { launch }), /retained/iu);
    assert.equal(commands.includes('rm'), false);
    const record = await ledger.getRun(run.runId);
    assert.equal(record.recovery.status, 'retained');
    assert.equal(record.recovery.workers[0].status, 'retained');
    assert.ok(record.recovery.blockers[0].includes('verify'));
    const recovered = await reconcileRunWorkers(ledger, record, { launch: docker(entry, 'owned').launch });
    assert.equal(recovered.status, 'ok');
  }
});

test('unknown worker receipts, unsafe links, and recorded failure without a receipt all block finish', async t => {
  const { ledger, create, root } = await fixture(t);
  const run = await create();
  await ledger.updateRun(run.runId, { state: 'failed(incomplete)', resources: ['engine worker cleanup failed: daemon unavailable'] });
  const runDir = ledger.runDir(run.runId);
  await writeFile(join(runDir, 'worker-unknown.json'), '{}');
  await symlink(root, join(runDir, 'worker-verify.json'));
  await assert.rejects(reconcileRunWorkers(ledger, run), /retained/iu);
  const record = await ledger.getRun(run.runId);
  assert.equal(record.recovery.blockers.length, 3);
  assert.match(record.recovery.blockers.join(' '), /engine|receipt/iu);
  assert.deepEqual(record.resources, ['engine worker cleanup failed: daemon unavailable']);
});

test('intended host branch, registration and path without a creation receipt are retained without removal', { timeout: 30000 }, async t => {
  const { ledger, create, root } = await fixture(t);
  const run = await create();
  const checkout = join(root, 'primary');
  await mkdir(checkout);
  const git = (...args) => execFileSync('git', ['-C', checkout, '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'develop');
  git('-c', 'user.name=fixture', '-c', 'user.email=test@localhost', 'commit', '--allow-empty', '-qm', 'base');
  const baseSha = git('rev-parse', 'HEAD');
  const branch = 'deps/test';
  const path = join(root, run.runId);
  const intended = { checkout, baseSha, branch, path };
  await ledger.updateRun(run.runId, { intended });
  git('worktree', 'add', '-q', '-b', branch, path, baseSha);
  await assert.rejects(reconcileInterrupted(ledger), /retained/iu);
  const host = (await ledger.getRun(run.runId)).recovery.host;
  assert.equal(host.status, 'retained');
  assert.equal(host.path, path);
  assert.equal(host.branchSha, baseSha);
  assert.equal(host.registered, true);
  assert.equal(git('rev-parse', branch), baseSha);
  git('worktree', 'remove', '--', path);
  await assert.rejects(reconcileRunWorkers(ledger, run), /retained/iu);
  git('branch', '-d', branch);
  assert.equal((await reconcileRunWorkers(ledger, run)).host.status, 'absent');
});

test('a live orphan engine retains its worker and exposes the owner without Docker teardown', { timeout: 30000 }, async t => {
  const { ledger, create } = await fixture(t);
  const run = await create();
  await ledger.updateRun(run.runId, { state: 'engine-running', enginePid: process.pid });
  const { entry } = await workerReceipt(ledger, run, 'engine');
  const { commands, launch } = docker(entry, 'owned');
  await assert.rejects(reconcileInterrupted(ledger, { launch }), /PID/iu);
  assert.equal(commands.length, 0);
  const actual = await ledger.getRun(run.runId);
  assert.equal(actual.state, 'engine-running');
  assert.equal(actual.recovery.status, 'retained');
  assert.equal(actual.recovery.workers[0].role, 'engine');
  assert.match(actual.recovery.blockers[0], new RegExp(String(process.pid)));
});
