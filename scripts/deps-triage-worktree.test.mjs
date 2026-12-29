import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRunWorktree, fetchBase, finishRunWorktree, importCandidateBundle, writeSeedBundle } from './deps-triage-worktree.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sutura-deps-tree-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const checkout = join(root, 'primary');
  const remote = join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', remote);
  git(root, 'init', '-q', '-b', 'develop', checkout);
  await writeFile(join(checkout, 'README'), 'base\n');
  await writeFile(join(checkout, '.gitignore'), 'ignored-file\n');
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', 'base');
  git(checkout, 'remote', 'add', 'origin', remote);
  git(checkout, 'push', '-qu', 'origin', 'develop');
  await writeFile(join(checkout, 'local-change'), 'owned by someone else\n');
  const repo = { checkout, slug: 'fixture/test', integrationBranch: 'develop' };
  const branch = 'deps/triage-example';
  const baseSha = await fetchBase(repo);
  const options = { repo, worktreeRoot: join(root, 'candidates'), runId: 'example', branch, baseSha };
  const primaryState = () => [git(checkout, 'rev-parse', 'HEAD'), git(checkout, 'symbolic-ref', 'HEAD'), git(checkout, 'status', '--porcelain')];
  return { root, checkout, branch, remote, baseSha, options, primaryState };
}

async function makeCandidate(f, receipt) {
  const seed = join(f.root, 'seed.bundle');
  await writeSeedBundle(receipt, seed);
  assert.equal((await stat(seed)).mode & 0o777, 0o600);
  const worker = join(f.root, 'worker');
  git(f.root, 'clone', '-q', '-b', f.branch, seed, worker);
  assert.equal(git(worker, 'rev-parse', 'HEAD'), f.baseSha);
  await writeFile(join(worker, '.gitattributes'), 'payload filter=tripwire\n');
  await writeFile(join(worker, 'payload'), 'candidate\n');
  git(worker, 'add', '.');
  git(worker, 'commit', '-qm', 'candidate');
  const sha = git(worker, 'rev-parse', 'HEAD');
  const bundle = join(f.root, 'candidate.bundle');
  git(worker, 'bundle', 'create', bundle, 'refs/heads/' + f.branch, '^' + f.baseSha);
  return { sha, bundle, worker };
}

test('round trip keeps primary and remote intact and never runs local hooks or configured filters', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const initial = f.primaryState();
  const hooks = join(f.root, 'hooks');
  await mkdir(hooks);
  const marker = join(f.root, 'executed');
  const hook = join(hooks, 'post-checkout');
  await writeFile(hook, '#!/bin/sh\ntouch "' + marker + '"\n');
  await chmod(hook, 0o755);
  git(f.checkout, 'config', 'core.hooksPath', hooks);
  git(f.checkout, 'config', 'filter.tripwire.smudge', 'touch "' + marker + '"; cat');
  git(f.checkout, 'config', 'filter.tripwire.clean', 'touch "' + marker + '"; cat');
  const receipt = await createRunWorktree(f.options);
  const { sha, bundle } = await makeCandidate(f, receipt);
  assert.equal(await importCandidateBundle(receipt, bundle, sha), sha);
  assert.equal(await readFile(join(receipt.path, 'payload'), 'utf8'), 'candidate\n');
  assert.equal(git(f.checkout, 'rev-parse', receipt.branch), sha);
  assert.deepEqual(f.primaryState(), initial);
  assert.equal(git(f.remote, 'for-each-ref', '--format=%(refname)'), 'refs/heads/develop');
  assert.equal((await finishRunWorktree(receipt, { candidateSha: sha })).status, 'retained');
  assert.equal((await finishRunWorktree(receipt, { candidateSha: sha, allowUnintegrated: true })).status, 'removed');
  assert.equal(git(f.checkout, 'branch', '--list', f.branch), '');
  await assert.rejects(stat(receipt.path), { code: 'ENOENT' });
  await assert.rejects(stat(marker), { code: 'ENOENT' });
});

test('rejects mismatched bundle SHA and retains existing branches, altered and ignored files', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const receipt = await createRunWorktree(f.options);
  await assert.rejects(createRunWorktree(f.options));
  const { sha, bundle } = await makeCandidate(f, receipt);
  await assert.rejects(importCandidateBundle(receipt, bundle, f.baseSha), /advertis|expected|mismatch/i);
  assert.equal(git(f.checkout, 'rev-parse', f.branch), f.baseSha);
  await writeFile(join(receipt.path, 'ignored-file'), 'owned\n');
  await assert.rejects(importCandidateBundle(receipt, bundle, sha), /dirty|uncommitted|ignored/i);
  assert.equal((await finishRunWorktree(receipt, { allowUnintegrated: true })).status, 'retained');
  await rm(join(receipt.path, 'ignored-file'));
  assert.equal((await finishRunWorktree({ ...receipt, path: f.checkout }, { allowUnintegrated: true })).status, 'retained');
  assert.equal((await finishRunWorktree(receipt, { allowUnintegrated: true })).status, 'removed');
});

test('an independently moved candidate tip is retained until proven integrated', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const receipt = await createRunWorktree(f.options);
  git(receipt.path, 'commit', '--allow-empty', '-qm', 'owner change');
  const before = git(receipt.path, 'rev-parse', 'HEAD');
  assert.equal((await finishRunWorktree(receipt, { candidateSha: f.baseSha, allowUnintegrated: true })).status, 'retained');
  assert.equal(git(f.checkout, 'rev-parse', f.branch), before);
});

test('cleanup verifies integration against the actual origin when an owner advances the candidate', { timeout: 30000 }, async t => {
  const f = await fixture(t);
  const receipt = await createRunWorktree(f.options);
  git(receipt.path, 'commit', '--allow-empty', '-qm', 'owner-integrated');
  const tip = git(receipt.path, 'rev-parse', 'HEAD');
  // Simulate integration by someone else, leaving local origin/develop stale.
  git(f.remote, 'fetch', '-q', f.checkout, 'refs/heads/' + f.branch + ':refs/heads/develop');
  assert.equal(git(f.checkout, 'rev-parse', 'origin/develop'), f.baseSha);
  assert.equal((await finishRunWorktree(receipt, { candidateSha:f.baseSha,expectedTip:f.baseSha,allowUnintegrated:true })).status,'retained');
  assert.equal((await finishRunWorktree(receipt, { candidateSha: f.baseSha })).status, 'removed');
  assert.equal(git(f.checkout, 'rev-parse', 'origin/develop'), tip);
});

test('base control tests the fetched base, records every gate, and leaves no candidate or reservation', async t => {
  const {runBaseControl} = await import('./deps-triage-control.mjs');
  const {createLedger} = await import('./deps-triage-ledger.mjs');
  const f = await fixture(t);
  const gates = [{name:'terminal',command:['npm','test'],timeoutMinutes:60}];
  const repo = {...f.options.repo,status:'ready',gates,workerImage:'sha256:' + 'd'.repeat(64)};
  const ledger = createLedger(join(f.root,'state'));
  const unlock = await ledger.lock();
  const [head,branch,status] = f.primaryState();
  const result = await runBaseControl({repo,ledger,worktreeRoot:f.options.worktreeRoot},{
    preflight:async image => assert.equal(image,repo.workerImage),runGates:async options=>{
      assert.equal(options.baseSha,f.baseSha);
      assert.equal(git(f.checkout,'bundle','list-heads',options.seedBundle),f.baseSha+' refs/heads/'+options.branch);
      assert.deepEqual(options.gates,gates);
      return [{name:'terminal',status:'timeout'}];
    }
  });
  await unlock();
  assert.equal(result.state,'failed(gates)');
  assert.equal(result.class,'base-control');
  assert.equal(result.costUsd,0);
  assert.equal(result.reservation,undefined);
  assert.equal(result.cleanup.status,'removed');
  assert.equal(git(f.checkout,'branch','--list','deps/*'),'');
  assert.deepEqual(f.primaryState(),[head,branch,status]);
});
