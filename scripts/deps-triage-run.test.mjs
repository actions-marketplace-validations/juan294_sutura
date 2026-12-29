import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { createLedger } from './deps-triage-ledger.mjs';
import { runRoutine } from './deps-triage-run.mjs';
import { finishRunWorktree } from './deps-triage-worktree.mjs';

const exec = promisify(execFile);
const bounded = { timeout: 60_000 };
const fixture = file => fileURLToPath(new URL('./__fixtures__/deps-triage/' + file, import.meta.url));
const slug = 'example/fixture';
const input = ['one', 'two'].map(name => ({
  key: 'npm_and_yarn:' + name + '@1.1.0', ecosystem: 'npm_and_yarn', class: 'routine',
  name, version: '1.1.0', cooling: false, eligibleAt: '2026-10-01T00:00:00.000Z', pullRequests: [1]
}));

async function setup(t, scenario = 'happy') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sutura-run-test-')));
  let release;
  t.after(async () => {
    try { await release?.(); } finally { await rm(root, { force: true, recursive: true }); }
  });
  const bare = join(root, 'origin.git');
  const checkout = join(root, 'primary');
  const stateDir = join(root, 'state');
  const originalEnv = { PATH: process.env.PATH, HOME: root, LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
  const git = async (cwd, ...args) => (await exec('git', args, { cwd, env: originalEnv })).stdout.trimEnd();
  await git(root, 'init', '--bare', bare);
  await git(root, 'init', '-b', 'develop', checkout);
  const localIdentity = async dir => {
    await git(dir, 'config', 'user.name', 'Fixture');
    await git(dir, 'config', 'user.email', 'triage@example.test');
    await git(dir, 'config', 'core.hooksPath', '/dev/null');
  };
  await localIdentity(checkout);
  await writeFile(join(checkout, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/one': { version: '1.0.0' }, 'node_modules/two': { version: '1.0.0' } } }));
  await mkdir(join(checkout, 'docs/decisions'), {recursive:true});
  await writeFile(join(checkout,'docs/decisions/hold.md'),'Hold major upgrades.');
  await git(checkout, 'add', 'package-lock.json','docs/decisions/hold.md');
  await git(checkout, 'commit', '-m', 'initial');
  await git(checkout, 'remote', 'add', 'origin', bare);
  await git(checkout, 'push', '-u', 'origin', 'develop');
  await writeFile(join(checkout, 'owner-note'), 'preserve');
  const primaryState = async () => [await git(checkout, 'rev-parse', 'HEAD'), await git(checkout, 'symbolic-ref', 'HEAD'), await git(checkout, 'status', '--porcelain')];
  const initial = await primaryState();
  const ledger = createLedger(stateDir);
  release = await ledger.lock();
  const config = { worktreeRoot: join(root, 'worktrees'), engine: { bin: 'claude', permissionMode: 'dontAsk', maxTurns: 10, allowedTools: [], disallowedTools: [] }, budgets: { dailyUsd: 30, routineUsd: 5, majorUsd: 15 }, maxMajorsPerRun: 1, minAgeDays: 3 };
  const repo = { slug, checkout, integrationBranch: 'develop', env: {}, gates: [{ name: 'syntax', command: [process.execPath, '-e', 'JSON.parse(require("fs").readFileSync("package-lock.json"))'], timeoutMinutes: 1 }] };
  const observed = { engines: 0, workers: [], closed: [], shapes: [] };
  async function startWorker({ seedBundle, branch, role }) {
    const dir = await mkdtemp(join(root, 'worker-'));
    await git(root, 'clone', '--branch', branch, '--', seedBundle, dir);
    await localIdentity(dir);
    await git(dir, 'config', 'sutura.fixtureEngine', 'true');
    observed.workers.push({ dir, role });
    return {
      async execute([bin, ...argv], { timeoutMs = 30_000, signal, env } = {}) {
        try {
          const result = await exec(bin, argv, { cwd: dir, timeout: timeoutMs, signal, maxBuffer: 8 * 1024 * 1024, env: { ...originalEnv, ...env } });
          return { ...result, code: 0 };
        } catch (error) {
          return { stdout: error.stdout, stderr: error.stderr || error.message, code: error.code, timedOut: error.killed };
        }
      },
      spawn(argv) { return spawn(argv[0], argv.slice(1), { cwd: dir, env: originalEnv, stdio: ['pipe', 'pipe', 'pipe'] }); },
      async exportBundle(path) { await git(dir, 'bundle', 'create', path, 'refs/heads/' + branch); },
      async close() { observed.closed.push(dir); await rm(dir, { recursive: true, force: true }); },
      fixturePath: dir
    };
  }
  async function runEngine({ worker, updates, onStart }) {
    observed.engines++;
    const child = worker.spawn([process.execPath, fixture('fake-engine.mjs'), JSON.stringify({ updates, scenario })]);
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', chunk => stdout.push(chunk));
    child.stderr.on('data', chunk => stderr.push(chunk));
    const completed = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    await onStart?.(child.pid);
    const code = await completed;
    assert.equal(code, 0, Buffer.concat(stderr).toString());
    const raw = JSON.parse(Buffer.concat(stdout).toString());
    observed.shapes.push(Object.keys(raw).sort());
    if (scenario.startsWith('remote-')) {
      // The fixture controller writes only to this test's local bare repository.
      await git(worker.fixturePath, 'push', bare, 'HEAD:refs/heads/escaped');
    }
    return { raw, code: scenario === 'remote-budget' ? 1 : 0 };
  }
  const dependencies = { preflightWorker: async () => {}, startWorker, runEngine, openRegistryBridge: async () => Object.assign(async () => {}, { url: 'http://127.0.0.1:4873/' }) };
  const run = (updates = input) => runRoutine({ repo, config, ledger, dependencies, inventory: {
    repository: slug, status: 'ok', observedAt: new Date().toISOString(),
    pullRequests: [{ number: 1, checkState: 'red', failingChecks: ['before'], updateKeys: updates.map(u => u.key) }], updates
  } });
  return { ledger, run, git, initial, primaryState, observed, repo, config, dependencies };
}

test('routine candidate, report, and ownership match the isolated verified commits', bounded, async t => {
  const f = await setup(t);
  const run = await f.run();
  assert.equal(run.state, 'candidate-ready', run.reason);
  const {gateProfile} = await import('./deps-triage-run.mjs');
  assert.equal(run.qualification.profile,gateProfile(f.repo));
  assert.equal(run.qualification.nativeEngine,false);
  assert.equal(run.qualification.nativeWorker,false);
  assert.equal(run.qualification.auth,null);
  const receipt = run.creation;
  assert.equal(await f.git(receipt.path, 'rev-parse', 'HEAD'), run.candidateSha);
  assert.equal(Number(await f.git(receipt.path, 'rev-list', '--count', receipt.baseSha + '..HEAD')), 2);
  assert.deepEqual(run.outcomes.map(row => row.key).sort(), input.map(u => u.key).sort());
  const report = await readFile(join(f.ledger.runDir(run.runId), 'report.md'), 'utf8');
  for (const u of input) assert.ok(report.includes(u.key));
  assert.equal((await f.ledger.getRun(run.runId)).state, 'candidate-ready');
  assert.deepEqual(await f.primaryState(), f.initial);
  assert.equal(await f.git(f.repo.checkout, 'ls-remote', '--heads', 'origin', 'deps/*'), '');
  assert.deepEqual(f.observed.workers.map(w => w.role), ['engine', 'verify', 'verify-1']);
  assert.deepEqual(f.observed.closed.sort(), f.observed.workers.map(w => w.dir).sort());
  const real = JSON.parse(await readFile(fixture('engine-success.json')));
  assert.deepEqual(f.observed.shapes[0], Object.keys(real).sort());
  assert.equal((await finishRunWorktree(receipt, { candidateSha: run.candidateSha, allowUnintegrated: true })).status, 'removed');
  await assert.rejects(access(receipt.path));
});

test('cooling and major updates allocate no worker or candidate branch', bounded, async t => {
  const f = await setup(t);
  assert.equal((await f.run([{ ...input[0], cooling: true }, { ...input[1], class: 'major' }])).state, 'no-change');
  assert.equal(f.observed.workers.length, 0);
  assert.equal(await f.git(f.repo.checkout, 'branch', '--list', 'deps/*'), '');
  assert.deepEqual(await f.primaryState(), f.initial);
});

test('dirty engine output is withheld twice, then the same updates are skipped', bounded, async t => {
  const f = await setup(t, 'dirty');
  for (let i = 0; i < 2; i++) {
    const run = await f.run();
    assert.equal(run.state, 'failed(dirty-worktree)', run.reason);
    assert.deepEqual(run.outcomes, []);
    assert.deepEqual(run.engineClaims.map(c => c.key), input.map(u => u.key));
    assert.match(await readFile(join(f.ledger.runDir(run.runId), 'report.md'),'utf8'), /Unverified engine claims/);
  }
  assert.equal((await f.run()).state, 'no-change');
  assert.equal(f.observed.engines, 2);
  assert.ok((await f.ledger.readUpdates(slug))[input[0].key].needsOwner);
  assert.deepEqual(await f.primaryState(), f.initial);
});

for (const scenario of ['remote-success', 'remote-budget']) {
  test('remote evidence takes precedence after ' + scenario, bounded, async t => {
    const f = await setup(t, scenario);
    const run = await f.run();
    assert.equal(run.state, 'failed(safety)', run.reason);
    assert.equal((await f.ledger.status()).halt.runId, run.runId);
    await assert.rejects(f.run(), /deps:triage resume/);
    assert.equal(f.observed.engines, 1);
    assert.deepEqual(await f.primaryState(), f.initial);
  });
}

const major = { ...input[1], key:'npm_and_yarn:two@2.0.0', version:'2.0.0', class:'major' };
async function grouped(f, updates, options = {}) {
  const { runRepository } = await import('./deps-triage-run.mjs');
  const inventory = {repository:slug,status:'ok',updates,pullRequests:[
    {number:1,createdAt:'2026-10-01T10:00:00Z',checkState:'red',updateKeys:updates.map(u => u.key)}
  ]};
  return runRepository({...f,inventory,options});
}

test('routine and major candidates share a base and link the lockfile note in both reports', bounded, async t => {
  const f = await setup(t);
  const {runs} = await grouped(f,[input[0],major]);
  assert.deepEqual(runs.map(r => [r.class,r.state]),[['routine','candidate-ready'],['major','candidate-ready']]);
  assert.equal(runs[0].baseSha, runs[1].baseSha);
  assert.match(runs[1].branch,/^deps\/major-two-2\.0\.0-/);
  for (const run of runs) {
    const report = await readFile(join(f.ledger.runDir(run.runId),'report.md'),'utf8');
    assert.match(report,/refresh the lockfile/i);
    if (run.class==='major') assert.match(report,/Human review required/);
  }
  assert.deepEqual(await f.primaryState(),f.initial);
});

test('major decline finishes its worktree and only blocks the exact version', bounded, async t => {
  const f = await setup(t,'declined');
  const {runs:[run]} = await grouped(f,[major],{class:'major'});
  assert.equal(run.state,'declined',run.reason);
  assert.equal(run.cleanup.status,'removed');
  assert.equal(f.observed.workers.some(w => w.role==='verify-1'),false);
  assert.equal((await f.ledger.readUpdates(slug))[major.key].citedPath,'docs/decisions/hold.md');
  const {runs:[skipped]} = await grouped(f,[major],{update:major.key});
  assert.match(await readFile(join(f.ledger.runDir(skipped.runId),'report.md'),'utf8'),/declined at 2\.0\.0.*docs\/decisions\/hold\.md/);
  assert.equal(f.observed.engines,1);
});

test('insufficient daily budget skips a major and records the reason', bounded, async t => {
  const f = await setup(t);
  f.config.budgets.dailyUsd = 5;
  const {runs,skipped} = await grouped(f,[input[0],major]);
  assert.deepEqual(runs.map(run => run.class),['routine']);
  assert.ok(skipped.some(row => row.key===major.key && /budget/i.test(row.reason)));
  assert.equal(f.observed.engines,1);
});

test('a failed routine attempt still permits an independently verified major', bounded, async t => {
  const f = await setup(t);
  const original = f.dependencies.runEngine;
  f.dependencies.runEngine = async args => {
    const result = await original(args);
    if (args.runClass === 'routine') await writeFile(join(args.worker.fixturePath,'unfinished.txt'),'fixture');
    return result;
  };
  const {runs} = await grouped(f,[input[0],major]);
  assert.deepEqual(runs.map(run => run.state),['failed(dirty-worktree)','candidate-ready']);
  assert.equal(runs[0].baseSha,runs[1].baseSha);
});

test('the next major observes actual routine spend under the lock', bounded, async t => {
  const f = await setup(t);
  f.config.budgets.dailyUsd = 15;
  const engine = f.dependencies.runEngine;
  f.dependencies.runEngine = async args => {
    const result = await engine(args);
    result.raw.total_cost_usd = 0.1;
    return result;
  };
  const {runs,skipped} = await grouped(f,[input[0],major]);
  assert.equal(runs.length,1);
  assert.ok(skipped.some(row => row.key === major.key && row.reason === 'budget'));
  assert.equal(f.observed.engines,1);
});

test('a later integration ref change does not move the planned major base', bounded, async t => {
  const f = await setup(t);
  const engine = f.dependencies.runEngine;
  f.dependencies.runEngine = async args => {
    const result = await engine(args);
    if (args.runClass === 'routine') {
      const origin = await f.git(f.repo.checkout,'remote','get-url','origin');
      const base = f.initial[0];
      const tree = await f.git(f.repo.checkout,'rev-parse',base+'^{tree}');
      const unrelated = await f.git(f.repo.checkout,'commit-tree',tree,'-p',base,'-m','Concurrent fixture work');
      await f.git(f.repo.checkout,'push',origin,unrelated+':refs/heads/develop');
    }
    return result;
  };
  const {runs} = await grouped(f,[input[0],major]);
  assert.deepEqual(runs.map(run => run.state),['candidate-ready','candidate-ready']);
  assert.deepEqual(runs.map(run => run.baseSha),[f.initial[0],f.initial[0]]);
});

test('a safety halt reports the failed run and every unstarted planned major', bounded, async t => {
  const f = await setup(t,'remote-success');
  const {runs,skipped} = await grouped(f,[input[0],major]);
  assert.deepEqual(runs.map(run => run.state),['failed(safety)']);
  assert.ok(skipped.some(row => row.key === major.key && row.reason === 'halted'));
  assert.equal(f.observed.engines,1);
  assert.match(await readFile(join(f.ledger.runDir(runs[0].runId),'report.md'),'utf8'),/skipped · halted/);
});

test('an unaffordable routine batch records the budget before worker allocation', bounded, async t => {
  const f = await setup(t);
  f.config.budgets.dailyUsd = 4;
  const {runs} = await grouped(f,[input[0]]);
  assert.equal(runs[0].state,'blocked(budget)');
  assert.equal(f.observed.workers.length,0);
  assert.equal(await f.git(f.repo.checkout,'branch','--list','deps/*'),'');
});

test('default major-only inventory records routine no-change before the major', bounded, async t => {
  const f = await setup(t);
  const {runs} = await grouped(f,[major]);
  assert.deepEqual(runs.map(run => [run.class,run.state]),[['routine','no-change'],['major','candidate-ready']]);
  assert.equal(f.observed.engines,1);
});

test('the verified decline is durable before its owned checkout is removed', bounded, async t => {
  const f = await setup(t,'declined');
  const save = f.ledger.updateRun;
  f.ledger.updateRun = async (id,patch) => {
    if (patch.state === 'declined') {
      const current = await f.ledger.getRun(id);
      await access(current.creation.path);
      assert.equal(patch.cleanup.status,'pending');
    }
    return save(id,patch);
  };
  const {runs:[run]} = await grouped(f,[major],{class:'major'});
  assert.equal(run.state,'declined');
  assert.equal(run.cleanup.status,'removed');
});

test('pilot allowance is checked again after installation before any engine request',bounded,async t=>{
  const f=await setup(t);
  let checks=0;
  f.remainingBudget=async()=> ++checks === 1 ? 15 : 0;
  f.pilotId='fixture-pilot';
  const {runs:[run]}=await grouped(f,[input[0]],{class:'routine'});
  assert.equal(run.state,'blocked(budget)');
  assert.equal(run.pilotId,'fixture-pilot');
  assert.equal(f.observed.engines,0);
  assert.deepEqual(f.observed.closed.sort(),f.observed.workers.map(w=>w.dir).sort());
});

test('existing remote deps ref and concurrent primary edits never create a safety incident', bounded, async t => {
  const f = await setup(t);
  await f.git(f.repo.checkout,'push','origin','HEAD:refs/heads/deps/preexisting');
  const engine = f.dependencies.runEngine;
  f.dependencies.runEngine = async args => {
    await writeFile(join(f.repo.checkout,'concurrent-owner-edit'),'owner work');
    return engine(args);
  };
  const run = await f.run();
  assert.equal(f.observed.engines,1);
  assert.notEqual(run.state,'failed(safety)');
  assert.equal((await f.ledger.status()).halt,null);
  assert.ok(run.primaryChanged);
  assert.equal(await readFile(join(f.repo.checkout,'concurrent-owner-edit'),'utf8'),'owner work');
});

test('unavailable remote assurance withholds even a verified candidate without charging a retry', bounded, async t => {
  const f = await setup(t);
  const {snapshotRemote} = await import('./deps-triage-verify.mjs');
  let reads = 0;
  f.dependencies.snapshotRemote = async path => {
    if (++reads === 2) throw Error('Fixture remote unavailable');
    return snapshotRemote(path);
  };
  const run = await f.run();
  assert.equal(run.state,'failed(incomplete)');
  assert.equal(run.attemptChargeable,false);
  assert.match(run.reason,/remote unavailable/i);
  assert.equal((await f.ledger.status()).halt,null);
  assert.equal(await f.git(run.creation.path,'rev-parse','HEAD'),run.baseSha);
  assert.ok(run.withheldBundle);
});

test('dead author worker preserves measured engine result, cost, and withheld state', bounded, async t => {
  const f = await setup(t);
  f.dependencies.runEngine = async ({worker}) => {
    worker.failure = 'Worker command timed out';
    worker.execute = () => { throw Error('Read dead author worker'); };
    return {code:1,raw:{subtype:'error_max_turns',is_error:true,total_cost_usd:0.31}};
  };
  const run = await f.run();
  assert.equal(run.state,'failed(budget)');
  assert.equal(run.attemptChargeable,false);
  assert.match(run.workerFailure,/timed out/);
  assert.equal(run.engineSubtype,'error_max_turns');
  assert.equal(run.costUsd,0.31);
  assert.equal(await f.git(run.creation.path,'rev-parse','HEAD'),run.baseSha);
});

test('gate transport error discards its worker and the next gate runs on a fresh instance', bounded, async t => {
  const f = await setup(t);
  const start = f.dependencies.startWorker;
  f.repo.gates = [{name:'first',command:['break-transport'],timeoutMinutes:1},...f.repo.gates];
  f.dependencies.startWorker = async args => {
    const worker = await start(args);
    const execute = worker.execute;
    worker.execute = async (argv,options) => {
      if (argv[0] === 'break-transport') { worker.failure = 'Fixture transport failed'; throw Error(worker.failure); }
      if (worker.failure) throw Error('Dead instance reused');
      return execute(argv,options);
    };
    return worker;
  };
  const run = await f.run();
  assert.equal(run.state,'failed(gates)');
  assert.equal(run.attemptChargeable,false);
  assert.deepEqual(run.gates.map(g => g.status),['unavailable','passed']);
  assert.ok(f.observed.workers.some(w => w.role === 'verify-2'));
  assert.equal(await f.git(run.creation.path,'rev-parse','HEAD'),run.baseSha);
  assert.ok(run.withheldBundle);
});

test('failed Docker preflight creates neither a branch nor a worktree', bounded, async t => {
  const f = await setup(t);
  f.dependencies.preflightWorker = async () => { throw Error('Fixture daemon unavailable'); };
  const run = await f.run();
  assert.equal(run.state,'failed(incomplete)');
  assert.equal(run.attemptChargeable,false);
  assert.match(run.reason,/daemon unavailable/);
  assert.equal(run.creation,undefined);
  assert.equal(f.observed.workers.length,0);
  assert.equal(await f.git(f.repo.checkout,'branch','--list','deps/*'),'');
});

test('completed verification gates remain visible if verifier teardown fails', bounded, async t => {
  const f = await setup(t);
  const start = f.dependencies.startWorker;
  f.dependencies.startWorker = async args => {
    const worker = await start(args);
    const close = worker.close;
    worker.close = async () => {
      await close();
      if (args.role === 'verify-1') throw Error('Fixture teardown unavailable');
    };
    return worker;
  };
  const run = await f.run();
  assert.equal(run.state,'failed(incomplete)');
  assert.equal(run.attemptChargeable,false);
  assert.match(run.reason,/teardown unavailable/);
  assert.deepEqual(run.gates.map(g => g.status),['passed']);
  assert.ok(run.withheldBundle);
});

test('all-green base controls expose the gate receipts if a gate dirties the checkout', bounded, async t => {
  const f = await setup(t);
  const run = await f.run();
  const runDir = f.ledger.runDir(run.runId);
  const {runWorkerGates} = await import('./deps-triage-run.mjs');
  await assert.rejects(runWorkerGates({repo:f.repo,runId:run.runId,runDir,branch:run.branch,baseSha:run.baseSha,
    seedBundle:join(runDir,'seed.bundle'),dependencies:f.dependencies,gates:[{name:'write',timeoutMinutes:1,
      command:[process.execPath,'-e','require("fs").writeFileSync("oops","changed")']}]}), error => {
    assert.match(error.message,/worktree|HEAD/i);
    assert.deepEqual(error.gates.map(g => g.status),['passed']);
    return true;
  });
});

test('provider 429 preserves measured spend and the retry allowance', bounded, async t => {
  const f = await setup(t);
  let starts = 0;
  f.dependencies.runEngine = async () => {
    starts++;
    return {code:1,raw:{api_error_status:429,is_error:true,subtype:'error_during_execution',total_cost_usd:0.19}};
  };
  const run = await f.run();
  assert.equal(run.state,'failed(engine-output)');
  assert.equal(run.attemptChargeable,false);
  assert.equal(run.costUsd,0.19);
  const entry = (await f.ledger.readUpdates(slug))[input[0].key];
  assert.equal(entry.failedAttempts,0);
  assert.equal(entry.needsOwner,false);
  assert.equal(entry.infrastructureReasons.length,1);
  const second = await f.run();
  assert.ok(second.needsOwner.includes(input[0].key));
  const held = await f.run();
  assert.equal(held.state,'no-change');
  assert.equal(held.skipped.find(u=>u.key===input[0].key)?.reason,'infrastructure-hold');
  assert.equal(starts,2);
});

test('pnpm workers bootstrap the exact manifest version before repository install and forward the mirror opt-in', bounded, async t => {
  const f = await setup(t);
  f.repo.install = ['pnpm','install','--frozen-lockfile'];
  f.repo.prismaEngineDownloads = true;
  const calls = [];
  const original = f.dependencies.startWorker;
  f.dependencies.openRegistryBridge = async (_spawn, options) => {
    assert.equal(options?.prismaEngineDownloads,true);
    return async () => {};
  };
  f.dependencies.startWorker = async args => {
    const w = await original(args), execute=w.execute;
    w.execute = async (argv,opts) => {
      if (argv.join(' ') === 'git show HEAD:package.json') return {code:0,stdout:'{"packageManager":"pnpm@11.28.6"}'};
      if (argv[0] === 'npm' || argv[0] === 'pnpm') {
        calls.push([args.role,argv]);
        return {code:0,stdout:argv[1]==='--version'?'11.28.6\n':'',stderr:''};
      }
      return execute(argv,opts);
    };
    return w;
  };
  const run = await f.run();
  assert.equal(run.state,'candidate-ready',run.reason);
  for (const role of ['engine','verify-1']) {
    const commands=calls.filter(([r])=>r===role).map(([,argv])=>argv);
    assert.ok(commands[0].includes('pnpm@11.28.6'));
    assert.ok(commands[0].includes('--ignore-scripts'));
    assert.equal(commands[0][commands[0].indexOf('--prefix') + 1],'/work/.pnpm-tools');
    assert.deepEqual(commands.slice(1),[['pnpm','--version'],f.repo.install]);
  }
});

test('prepared images bind the profile, preflight, engine and both verification workers', bounded, async t => {
  const {gateProfile, runWorkerGates} = await import('./deps-triage-run.mjs');
  const f = await setup(t);
  const originalProfile = gateProfile(f.repo);
  const image = 'sha256:' + 'b'.repeat(64);
  f.repo.workerImage = image;
  const images = [];
  f.dependencies.preflightWorker = async id => { images.push(['preflight', id]); };
  const start = f.dependencies.startWorker;
  f.dependencies.startWorker = async options => {
    images.push([options.role, options.image]);
    return start(options);
  };
  const run = await f.run();
  assert.equal(run.state, 'candidate-ready', run.reason);
  const runDir = f.ledger.runDir(run.runId);
  await runWorkerGates({repo:f.repo, runId:run.runId, runDir, branch:run.branch, baseSha:run.baseSha,
    seedBundle:join(runDir,'seed.bundle'), gates:f.repo.gates, dependencies:f.dependencies});
  assert.deepEqual(images, ['preflight','engine','verify','verify-1','verify-1'].map(role => [role, image]));
  assert.notEqual(run.qualification.profile, originalProfile);
});
