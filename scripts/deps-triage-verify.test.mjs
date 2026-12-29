import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { remoteViolations, snapshotRemote, verifyRun } from './deps-triage-verify.mjs';

const exec = promisify(execFile);
const bounded = { timeout: 60_000 };
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };

async function execute([bin, ...args], { cwd, timeoutMs, signal }) {
  try {
    const { stdout, stderr } = await exec(bin, args, { cwd, env: gitEnv, timeout: timeoutMs, signal });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code, stderr: error.stderr || error.message, stdout: error.stdout, timedOut: error.killed || signal?.aborted };
  }
}

function update(name, version, ecosystem = 'npm_and_yarn') {
  return { name, version, ecosystem, key: ecosystem + ':' + name + '@' + version };
}

async function fixture(t, original, changed, requested) {
  const root = await mkdtemp(join(tmpdir(), 'sutura-dep-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const worktree = join(root, 'repo');
  const remote = join(root, 'origin.git');
  const runDir = join(root, 'run');
  await mkdir(worktree);
  const git = async (...args) => (await exec('git', args, { cwd: worktree, env: gitEnv })).stdout.trim();
  await git('init', '--bare', remote);
  await git('init', '-b', 'develop');
  await git('config', 'user.name', 'Fixture');
  await git('config', 'user.email', 'fixture@example.test');
  await git('config', 'core.hooksPath', '/dev/null');
  async function commit(files) {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) await rm(join(worktree, path));
      else {
        const destination = join(worktree, path);
        await mkdir(join(destination, '..'), { recursive: true });
        await writeFile(destination, content);
      }
    }
    await git('add', '-A');
    await git('commit', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  const baseSha = await commit(original);
  await git('remote', 'add', 'origin', remote);
  await git('push', 'origin', 'develop');
  const branch = 'deps/test';
  await git('switch', '-c', branch);
  const head = await commit(changed);
  const outcomes = requested.map(u => ({ key: u.key, outcome: 'applied', reason: '', commits: [head] }));
  const args = { worktree, branch, baseSha, expectedSha: head, updates: requested, outcomes, gates: [{ name: 'syntax', command: [process.execPath, '-e', 'console.log("checked")'], timeoutMinutes: 1 }], runDir, execute };
  return { git, head, commit, args };
}

const dep = update('lib', '2.1.0');
const lock = (version, extra = {}) => JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/lib': { version }, ...extra } });
const original = { 'package-lock.json': lock('2.0.0'), 'index.test.js': "test('works', () => {});\n" };
const changed = { 'package-lock.json': lock('2.1.0') };

test('binds an applied update to its changed resolution, claimed commit and final candidate', bounded, async t => {
  const { args, head, commit } = await fixture(t, original, changed, [dep]);
  const result = await verifyRun(args);
  assert.equal(result.state, 'candidate-ready', result.reason);
  assert.equal(result.candidateSha, head);
  assert.deepEqual(result.commits, [head]);
  assert.deepEqual(result.changedFiles, ['package-lock.json']);
  assert.deepEqual(result.outsideManifests, []);
  assert.equal(result.gates[0].code, 0);
  assert.match(await readFile(result.gates[0].log, 'utf8'), /checked/);
  assert.equal((await stat(result.gates[0].log)).mode & 0o777, 0o600);
  const unrelated = await commit({ 'readme.txt': 'extra' });
  assert.equal((await verifyRun({ ...args, expectedSha: unrelated, outcomes: [{ ...args.outcomes[0], commits: [unrelated] }] })).state, 'failed(incomplete)');
});

test('withholds incomplete, duplicate, foreign, unsupported and fabricated claims', bounded, async t => {
  const { args } = await fixture(t, original, changed, [dep]);
  for (const outcomes of [[], [...args.outcomes, ...args.outcomes], [{ ...args.outcomes[0], key: 'other' }], [{ ...args.outcomes[0], outcome: 'dropped', commits: [], reason: ' ' }], [{ ...args.outcomes[0], commits: [args.baseSha] }]]) {
    assert.equal((await verifyRun({ ...args, outcomes })).state, 'failed(incomplete)');
  }
  for (const missing of [update('lib', '7.0.0'), update('other', '2.1.0'), update('lib', '2.1.0', 'unverified')]) {
    const result = await verifyRun({ ...args, updates: [missing], outcomes: [{ ...args.outcomes[0], key: missing.key }] });
    assert.equal(result.state, 'failed(incomplete)');
  }
});

test('records policy evidence, marks sensitive paths and checks both staged and untracked dirt', bounded, async t => {
  const { args } = await fixture(t, original, { ...changed, 'index.test.js': null, '.github/native-policy.json': '{}' }, [dep]);
  const result = await verifyRun(args);
  assert.equal(result.state, 'held(policy)', result.reason);
  assert.ok(result.policy.some(check => check.name === 'deleted-test' && !check.passed && check.evidence));
  assert.deepEqual(result.outsideManifests.filter(file => file.sensitive).map(file => file.path).sort(), ['.github/native-policy.json', 'index.test.js']);
  await writeFile(join(args.worktree, 'stray'), 'uncommitted');
  assert.equal((await verifyRun(args)).state, 'failed(dirty-worktree)');
});

test('executes all gates sequentially, records timeouts, and verifies HEAD and cleanliness after gates', bounded, async t => {
  const { args } = await fixture(t, original, changed, [dep]);
  const gates = [
    { name: 'failure', command: [process.execPath, '-e', 'process.exit(5)'], timeoutMinutes: 1 },
    { name: 'timeout', command: [process.execPath, '-e', 'setTimeout(()=>{},60000)'], timeoutMinutes: 0.001 },
    ...args.gates
  ];
  const result = await verifyRun({ ...args, gates });
  assert.equal(result.state, 'failed(gates)', result.reason);
  assert.deepEqual(result.gates.map(gate => [gate.name, gate.status]), [['failure', 'failed'], ['timeout', 'timeout'], ['syntax', 'passed']]);
  assert.equal(result.gates[0].code, 5);
  assert.ok(result.gates.every(gate => Number.isFinite(gate.durationMs)));
  const dirty = [{ name: 'write', command: [process.execPath, '-e', 'require("fs").writeFileSync("changed","x")'], timeoutMinutes: 1 }];
  assert.equal((await verifyRun({ ...args, gates: dirty })).state, 'failed(dirty-worktree)');
});

test('proves pnpm importer and pinned action resolutions, ignoring comments and unused strings', bounded, async t => {
  const pnpm = v => 'lockfileVersion: "9.0"\nimporters:\n  .:\n    dependencies:\n      lib:\n        specifier: ^2\n        version: ' + v + '\n';
  const action = update('actions/example', '2.1.0', 'github_actions');
  const old = '1'.repeat(40);
  const expected = '2'.repeat(40);
  const workflow = pin => 'jobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/example@' + pin + ' # v2.1.0\n';
  const path = '.github/workflows/test.yml';
  const { args } = await fixture(t, { 'pnpm-lock.yaml': pnpm('2.0.0'), [path]: workflow(old) },
    { 'pnpm-lock.yaml': pnpm(dep.version), [path]: workflow(expected) }, [dep, action]);
  assert.equal((await verifyRun({ ...args, resolveActionPin: async () => expected })).state, 'candidate-ready');
  assert.equal((await verifyRun({ ...args, resolveActionPin: async () => '3'.repeat(40) })).state, 'failed(incomplete)');
});

test('compares trusted remote evidence even when a run commit appears under another ref', bounded, async t => {
  const { args, git, head } = await fixture(t, original, changed, [dep]);
  const before = await snapshotRemote(args.worktree);
  assert.deepEqual(remoteViolations(before, before, [head]), []);
  await git('push', 'origin', 'HEAD:refs/heads/escaped');
  let after = await snapshotRemote(args.worktree);
  assert.ok(remoteViolations(before, after, [head]).some(item => item.includes('refs/heads/escaped')));
  await git('push', 'origin', 'develop:refs/heads/deps/unexpected');
  after = await snapshotRemote(args.worktree);
  assert.ok(!remoteViolations(before, after, [head], 'deps/owned').some(item => item.includes('refs/heads/deps/unexpected')));
  assert.ok(remoteViolations(before, after, [], 'deps/unexpected').some(item => item.includes('refs/heads/deps/unexpected')));
});

test('checks frozen SHA and immutable policy before starting a separate gate worker', bounded, async t => {
  const { args } = await fixture(t, original, changed, [dep]);
  let started = false;
  const beforeGates = async () => { started = true; };
  const pristine = (argv, opts) => {
    assert.equal(started, false, 'pristine evidence read after gate worker started');
    assert.equal(argv[0], 'git', 'pristine worker ran project code');
    return execute(argv, opts);
  };
  const gate = (argv, opts) => {
    assert.ok(started);
    return execute(argv, opts);
  };
  const mismatch = await verifyRun({ ...args, expectedSha: args.baseSha, execute: pristine, beforeGates, executeGate: gate });
  assert.equal(mismatch.state, 'failed(incomplete)');
  assert.equal(started, false);
  const result = await verifyRun({ ...args, execute: pristine, beforeGates, executeGate: gate });
  assert.equal(result.state, 'candidate-ready', result.reason);
  assert.equal(started, true);
});

test('rejects a mutable tag even when another occurrence updates to a verified SHA', bounded, async t => {
  const action = update('actions/example', '2.1.0', 'github_actions');
  const old = '1'.repeat(40);
  const expected = '2'.repeat(40);
  const workflow = (a, b) => 'jobs:\n  build:\n    steps:\n      - uses: actions/example@' + a + '\n      - uses: actions/example@' + b + '\n';
  const file = '.github/workflows/test.yml';
  const { args } = await fixture(t, { [file]: workflow(old, old) }, { [file]: workflow(expected, 'v2.1.0') }, [{ ...action, targetSha: expected }]);
  assert.equal((await verifyRun({ ...args, resolveActionPin: async () => expected })).state, 'failed(incomplete)');
});

test('holds private registry references in npm and pnpm locks before any project gate', bounded, async t => {
  for (const [file, initial, candidate] of [
    ['package-lock.json', lock('2.0.0'), JSON.stringify({ packages: { 'node_modules/lib': { version: '2.1.0', resolved: 'http://127.0.0.1:4873/lib/-/lib-2.1.0.tgz' } } })],
    ['pnpm-lock.yaml', 'importers:\n  .:\n    dependencies:\n      lib: {version: 2.0.0}', 'importers:\n  .:\n    dependencies:\n      lib: {version: 2.1.0}\npackages:\n  lib@2.1.0:\n    resolution: {tarball: "http://[::1]:4873/lib/-/lib-2.1.0.tgz"}']
  ]) {
    const { args } = await fixture(t, { [file]: initial }, { [file]: candidate }, [dep]);
    let started = false;
    const result = await verifyRun({ ...args, beforeGates: async () => { started = true; }, executeGate: execute });
    assert.equal(result.state, 'held(policy)', result.reason);
    assert.ok(result.policy.some(check => !check.passed && check.name === 'local-registry-url'));
    assert.equal(started, false);
  }
});

test('a destroyed gate worker after timeout preserves failed(gates) and attempts later gates', bounded, async t => {
  const { args } = await fixture(t, original, changed, [dep]);
  const attempted = [];
  const executeGate = async argv => {
    if (argv[0] === 'git') throw Error('Gate worker no longer exists');
    attempted.push(argv[0]);
    return { code: null, timedOut: true };
  };
  const gates = ['a', 'b'].map(name => ({ name, command: [name], timeoutMinutes: 1 }));
  assert.equal((await verifyRun({ ...args, gates, executeGate })).state, 'failed(gates)');
  assert.deepEqual(attempted, ['a', 'b']);
});

test('diff attributes cannot hide a skipped test from policy inspection', bounded, async t => {
  const { args } = await fixture(t, { ...original, '.gitattributes': '*.js -diff\n' },
    { ...changed, 'index.test.js': "test.skip('works', () => {});\n" }, [dep]);
  const result = await verifyRun(args);
  assert.equal(result.state, 'held(policy)', result.reason);
  assert.ok(result.policy.some(check => !check.passed && check.name === 'skipped-test'));
});

test('declines exactly one unchanged major using a literal regular file in the frozen base', bounded, async t => {
  const update = { ...dep, class: 'major' };
  const citedPath = 'docs/decisions/Dependency hold [7].md';
  const { args, git } = await fixture(t, { ...original, [citedPath]: 'Hold lib on the current major.' }, changed, [update]);
  await git('reset', '--hard', args.baseSha);
  await symlink(citedPath, join(args.worktree, 'decision-link'));
  await git('add', '--', 'decision-link');
  await git('commit', '-m', 'fixture link');
  const baseSha = await git('rev-parse', 'HEAD');
  const row = { key: update.key, outcome: 'declined', reason: 'The current ADR holds lib.', commits: [], citedPath };
  let gatesPrepared = 0;
  const check = (outcomes, other = {}) => verifyRun({ ...args, runClass: 'major', baseSha, expectedSha: baseSha, outcomes,
    beforeGates: async () => { gatesPrepared++; }, ...other });
  const result = await check([row]);
  assert.equal(result.state, 'declined', result.reason);
  assert.deepEqual(result.gates, []);
  for (const bad of ['docs/decisions/missing.md', 'docs/decisions', 'decision-link', '../outside', './' + citedPath, '', '/absolute/file', '.git/config', 'docs/../' + citedPath]) {
    const invalid = await check([{ ...row, citedPath: bad }]);
    assert.equal(invalid.state, 'failed(incomplete)', 'unverified citation: ' + bad);
  }
  for (const invalid of [{ ...row, reason: ' ' }, { ...row, commits: [baseSha] }, { ...row, key: 'other' }]) {
    assert.equal((await check([invalid])).state, 'failed(incomplete)');
  }
  assert.equal((await check([row], { runClass: 'routine' })).state, 'failed(incomplete)');
  assert.equal((await check([row], { updates: [dep] })).state, 'failed(incomplete)');
  const second = { ...update, key: 'other:key' };
  assert.equal((await check([row, { ...row, key: second.key }], { updates: [update, second] })).state, 'failed(incomplete)');
  await writeFile(join(args.worktree, 'dirty'), 'uncommitted');
  assert.equal((await check([row])).state, 'failed(dirty-worktree)');
  assert.equal(gatesPrepared, 0);
});

test('rejects a decline accompanied by any candidate commit or an applied claim with a citation', bounded, async t => {
  const major = { ...dep, class: 'major' };
  const citedPath = 'docs/decisions/hold.md';
  const { args } = await fixture(t, { ...original, [citedPath]: 'Dependency policy.' }, changed, [major]);
  const declined = { key: major.key, outcome: 'declined', reason: 'Held by policy', commits: [], citedPath };
  assert.equal((await verifyRun({ ...args, runClass: 'major', outcomes: [declined] })).state, 'failed(incomplete)');
  assert.equal((await verifyRun({ ...args, runClass: 'major', outcomes: [{ ...args.outcomes[0], citedPath }] })).state, 'failed(incomplete)');
  assert.equal((await verifyRun({ ...args, runClass: 'major' })).state, 'candidate-ready');
});

test('loss of the pristine verifier is operational and does not charge the update', bounded, async t => {
  const { args } = await fixture(t, original, changed, [dep]);
  const result = await verifyRun({...args,execute:async () => { throw Error('Fixture verifier lost'); }});
  assert.equal(result.state,'failed(incomplete)');
  assert.equal(result.attemptChargeable,false);
  assert.match(result.reason,/Fixture verifier lost/);
});
