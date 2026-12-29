import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLedger } from './deps-triage-ledger.mjs';
import { createRunWorktree, finishRunWorktree } from './deps-triage-worktree.mjs';
import { trackCandidates } from './deps-triage-track.mjs';

const bounded = { timeout: 30000 };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Fixture', '-c', 'user.email=test@localhost',
  '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trimEnd();
const update = name => ({ key: 'npm:' + name + '@2.0.0', name, ecosystem: 'npm', version: '2.0.0' });
const lock = (overrides = {}) => JSON.stringify({ packages: Object.fromEntries(['lib', 'other'].map(name =>
  ['node_modules/' + name, { version: overrides[name] ?? '1.0.0' }])), ...overrides.extra });

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sutura-track-')));
  let release;
  t.after(async () => { try { await release?.(); } finally { await rm(root, { recursive: true, force: true }); } });
  const primary = join(root, 'primary');
  const remote = join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', remote);
  git(root, 'init', '-q', '-b', 'develop', primary);
  await writeFile(join(primary, 'package-lock.json'), lock());
  await writeFile(join(primary, 'fixture.txt'), 'base\n');
  git(primary, 'add', '.');
  git(primary, 'commit', '-qm', 'base');
  git(primary, 'remote', 'add', 'origin', remote);
  const baseSha = git(primary, 'rev-parse', 'HEAD');
  const push = (ref = 'develop') => git(remote, 'fetch', '-q', primary, '+' + ref + ':refs/heads/develop');
  push();
  const repo = { checkout: primary, slug: 'fixture/example', integrationBranch: 'develop', status: 'ready' };
  const config = { repositories: [repo], worktreeRoot: join(root, 'worktrees') };
  let clock = Date.parse('2026-12-10T09:00:00Z');
  const now = () => new Date(clock);
  const ledger = createLedger(join(root, 'state'), { now });
  release = await ledger.lock();
  async function candidate(names = ['lib'], runClass = 'routine') {
    clock += 1000;
    const updates = names.map(update);
    const run = await ledger.createRun({ repository: repo.slug, updates, class: runClass });
    const branch = 'deps/candidate-' + run.runId;
    const creation = await createRunWorktree({ repo, worktreeRoot: config.worktreeRoot, runId: run.runId, baseSha, branch });
    await writeFile(join(creation.path, 'package-lock.json'), lock(Object.fromEntries(names.map(name => [name, '2.0.0']))));
    git(creation.path, 'commit', '-qam', 'update dependencies');
    const first = git(creation.path, 'rev-parse', 'HEAD');
    await writeFile(join(creation.path, 'fixture.txt'), 'candidate\n');
    git(creation.path, 'commit', '-qam', 'migration');
    const candidateSha = git(creation.path, 'rev-parse', 'HEAD');
    return ledger.updateRun(run.runId, { state: 'candidate-ready', candidateSha, baseSha, branch, creation,
      outcomes: updates.map(u => ({ key: u.key, outcome: 'applied-with-fix', commits: [first] })), commits: [first,candidateSha] });
  }
  const track = () => trackCandidates({ config, ledger, now });
  const get = run => ledger.getRun(run.runId);
  return { root, primary, remote, push, config, ledger, candidate, track, get, now, advance: ms => { clock += ms; } };
}

for (const mode of ['fast-forward', 'rebase', 'squash']) {
  test(mode + ' records unchanged integration, removes the owned checkout and freezes the first result', bounded, async t => {
    const f = await fixture(t);
    const run = await f.candidate();
    if (mode === 'fast-forward') git(f.primary, 'merge', '-q', '--ff-only', run.branch);
    else {
      await writeFile(join(f.primary, 'unrelated.txt'), 'new on integration\n');
      git(f.primary, 'add', '.');
      git(f.primary, 'commit', '-qm', 'independent');
      if (mode === 'rebase') for (const sha of run.commits) git(f.primary, 'cherry-pick', sha);
      else {
        git(f.primary, 'merge', '--squash', run.branch);
        git(f.primary, 'commit', '-qm', 'integrate both changes');
      }
    }
    f.push();
    await f.track();
    const recorded = await f.get(run);
    assert.equal(recorded.tracking.state, 'integrated-unchanged');
    assert.equal(recorded.cleanup.status, 'removed');
    await assert.rejects(access(run.creation.path), { code: 'ENOENT' });
    await writeFile(join(f.primary, 'fixture.txt'), 'later change\n');
    git(f.primary, 'commit', '-qam', 'later edit'); f.push();
    f.advance(86400000);
    await f.track();
    assert.deepEqual((await f.get(run)).tracking, recorded.tracking);
  });
}

test('a modified squash retains update-specific attribution; incidental overlap stays open', bounded, async t => {
  const f = await fixture(t);
  const run = await f.candidate();
  // The verifier requires at least one supporting commit. Other commits
  // listed in the same outcome can contain unrelated or generic edits.
  await f.ledger.updateRun(run.runId, { outcomes: run.outcomes.map(outcome => ({ ...outcome, commits: run.commits })) });
  git(f.primary, 'cherry-pick', run.candidateSha);
  f.push();
  await f.track();
  assert.equal((await f.get(run)).tracking.state, 'candidate-ready');
  await writeFile(join(f.primary, 'fixture.txt'), 'candidate\n');
  await writeFile(join(f.primary, 'package-lock.json'), lock({ other: '2.0.0' }));
  git(f.primary, 'commit', '-qam', 'unrelated dependency and fixture edit'); f.push();
  await f.track();
  assert.equal((await f.get(run)).tracking.state, 'candidate-ready');
  await writeFile(join(f.primary, 'package-lock.json'), lock({ lib: '2.0.0', other: '2.0.0' }));
  await writeFile(join(f.primary, 'fixture.txt'), 'owner adjusted migration\n');
  git(f.primary, 'commit', '-qam', 'apply the requested update with other changes'); f.push();
  await f.track();
  assert.equal((await f.get(run)).tracking.state, 'integrated-modified');
  assert.equal((await f.get(run)).cleanup.status, 'retained');
});

test('supersession requires an available verified candidate covering every applied update in the same class', bounded, async t => {
  const f = await fixture(t);
  const older = await f.candidate(['lib', 'other']);
  const partial = await f.candidate(['lib']);
  const independent = await f.candidate(['other'], 'major');
  f.advance(8 * 86400000);
  await f.track();
  assert.equal((await f.get(older)).tracking.state, 'stale');
  const newer = await f.candidate(['lib', 'other']);
  await f.track();
  assert.equal((await f.get(older)).tracking.supersededBy, newer.runId);
  assert.equal((await f.get(partial)).tracking.state, 'superseded');
  assert.equal((await f.get(independent)).tracking.state, 'stale');
  assert.equal((await f.get(newer)).tracking.state, 'candidate-ready');
});

test('superseded cleanup retains dirty or owner-moved checkout; retries when it is safe', bounded, async t => {
  const f = await fixture(t);
  const moved = await f.candidate();
  git(moved.creation.path, 'commit', '--allow-empty', '-qm', 'owner');
  const dirty = await f.candidate();
  const note = join(dirty.creation.path, 'owner-note');
  await writeFile(note, 'owned');
  const newer = await f.candidate();
  await f.track();
  for (const run of [moved, dirty]) {
    const result = await f.get(run);
    assert.equal(result.tracking.state, 'superseded');
    assert.equal(result.tracking.supersededBy, newer.runId);
    assert.equal(result.cleanup.status, 'retained');
  }
  assert.equal(await readFile(note, 'utf8'), 'owned');
  await rm(note); await f.track();
  assert.equal((await f.get(dirty)).cleanup.status, 'removed');
  assert.equal((await f.get(moved)).cleanup.status, 'retained');
});

test('a crash after cleanup and before its receipt is reconciled without deleting any new branch', bounded, async t => {
  const f = await fixture(t);
  const run = await f.candidate();
  await f.ledger.updateRun(run.runId, { tracking: { state: 'integrated-unchanged', at: f.now().toISOString(), reason: 'frozen fixture evidence' } });
  await finishRunWorktree(run.creation, { candidateSha: run.candidateSha, allowUnintegrated: true, expectedTip: run.candidateSha });
  await f.track();
  assert.equal((await f.get(run)).cleanup.status, 'removed');
  const other = await f.candidate();
  await f.ledger.updateRun(other.runId, { tracking: { state: 'integrated-unchanged', at: f.now().toISOString() } });
  await finishRunWorktree(other.creation, { candidateSha: other.candidateSha, allowUnintegrated: true });
  git(f.primary, 'branch', other.branch, other.candidateSha);
  await f.track();
  assert.equal((await f.get(other)).cleanup.status, 'retained');
  assert.equal(git(f.primary, 'rev-parse', other.branch), other.candidateSha);
});

test('a squash with owner edits recognizes a verified SHA-pinned action', bounded, async t => {
  const f = await fixture(t);
  const old = '1'.repeat(40), targetSha = '2'.repeat(40);
  const path = '.github/workflows/ci.yml';
  const workflow = pin => 'jobs:\n  ci:\n    steps:\n      - uses: actions/example@' + pin + '\n';
  await mkdir(join(f.primary, '.github/workflows'), {recursive:true});
  await writeFile(join(f.primary, path), workflow(old));
  git(f.primary, 'add', '.'); git(f.primary, 'commit', '-qm', 'previous action pin');
  const baseSha = git(f.primary, 'rev-parse', 'HEAD'); f.push();
  const update = { key:'github_actions:actions/example@2', ecosystem:'github_actions', name:'actions/example', version:'2' };
  const run = await f.ledger.createRun({repository:'fixture/example',class:'routine',updates:[update]});
  const branch = 'deps/candidate-' + run.runId;
  const creation = await createRunWorktree({repo:f.config.repositories[0],worktreeRoot:f.config.worktreeRoot,runId:run.runId,baseSha,branch});
  await writeFile(join(creation.path,path),workflow(targetSha));
  git(creation.path,'commit','-qam','update action');
  const first = git(creation.path,'rev-parse','HEAD');
  await writeFile(join(creation.path,'fixture.txt'),'adapt migration\n');
  git(creation.path,'commit','-qam','adapt');
  const candidateSha = git(creation.path,'rev-parse','HEAD');
  await f.ledger.updateRun(run.runId,{state:'candidate-ready',creation,baseSha,candidateSha,branch,verifiedInputs:[{...update,targetSha}],outcomes:[{key:update.key,outcome:'applied-with-fix',commits:[first]}]});
  git(f.primary,'merge','--squash',branch);
  await writeFile(join(f.primary,'fixture.txt'),'adapted by owner\n');
  git(f.primary,'commit','-qam','squash with edit'); f.push();
  await f.track();
  assert.equal((await f.get(run)).tracking.state,'integrated-modified');
});

test('a local squash awaiting push keeps its original candidate open through supersession', bounded, async t => {
  const f = await fixture(t);
  const first = await f.candidate();
  git(f.primary,'merge','--squash',first.branch); git(f.primary,'commit','-qm','owner integration');
  await f.candidate();
  f.advance(8*86400000);
  await f.track();
  const pending = await f.get(first);
  assert.equal(pending.tracking.state,'awaiting-push');
  assert.equal(pending.tracking.localIntegrationSha,git(f.primary,'rev-parse','refs/heads/develop'));
  assert.equal(pending.cleanup,undefined);
  f.push();
  await f.track();
  const integrated = await f.get(first);
  assert.equal(integrated.tracking.state,'integrated-unchanged');
  assert.equal(integrated.cleanup.status,'removed');
});
