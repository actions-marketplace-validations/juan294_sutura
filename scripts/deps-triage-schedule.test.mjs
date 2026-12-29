import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { notifyPass, probeChild, renderPlist, scheduleCommand } from './deps-triage-schedule.mjs';

const bounded = { timeout: 30_000 };

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sutura-schedule-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stateDir = join(root, '.sutura', 'deps-triage');
  const agentsDir = join(root, 'LaunchAgents');
  const logsDir = join(root, 'Logs');
  for (const dir of [stateDir, agentsDir, logsDir, join(root, '.git'), join(root, 'scripts')]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const jobs = new Map(), calls = [], engineCalls = [];
  let day = 0, rejectBootstrap = false, finishProbe = true, subscription = 'max';
  const now = () => new Date(Date.UTC(2026, 11, 11 + day));
  const config = { engine: { bin: 'claude' }, schedule: { hour: 9, minute: 5 } };
  const exec = async (bin, argv, options) => {
    if (bin === 'claude') {
      engineCalls.push({argv, options});
      return { stdout: JSON.stringify(argv[0] === 'auth' ? { loggedIn: true, authMethod: 'claude.ai', subscriptionType: subscription }
        : { type:'result', subtype:'success', is_error:false, result:'OK', total_cost_usd:0.001 }) };
    }
    assert.equal(bin, '/bin/launchctl');
    calls.push(argv);
    if (argv[0] === 'print') {
      const job = jobs.get(argv[1]);
      if (!job) throw Object.assign(Error('unknown job'), { code: 113, stderr: 'Could not find service "' + argv[1].split('/').at(-1) + '" in domain for user gui: 501' });
      return { stdout: 'gui/501/example = {\n\tpath = ' + job.path + '\n\tstate = waiting\n\tenvironment = {\n\t\tSUTURA_DEPS_JOB_ID => ' + job.token + '\n\t}\n}\n' };
    }
    if (argv[0] === 'bootout') { jobs.delete(argv[1]); return { stdout: '' }; }
    assert.equal(argv[0], 'bootstrap');
    const path = argv[2];
    const plist = await readFile(path, 'utf8');
    const value = key => plist.match(new RegExp('<key>' + key + '</key>\\s*<string>([^<]+)</string>'))[1];
    if (rejectBootstrap) throw Error('bootstrap refused');
    const token = value('SUTURA_DEPS_JOB_ID');
    jobs.set('gui/501/' + value('Label'), { path, token });
    if (finishProbe && plist.includes('<string>--probe-child</string>')) {
      const request = plist.match(/<string>--probe-child<\/string>\s*<string>([^<]+)<\/string>/)[1];
      await probeChild(request, { root, stateDir, token, now, exec, env: { HOME: root, PATH: '/bin', ANTHROPIC_API_KEY:'forbidden' } });
    }
    return { stdout: '' };
  };
  const opts = { root, stateDir, config, agentsDir, logsDir, uid:501, platform:'darwin', now, exec, probeTimeoutMs:500, pollMs:5 };
  return { root, stateDir, agentsDir, logsDir, config, jobs, calls, engineCalls,
    run: action => scheduleCommand(action, opts),
    advance(days) { day += days; }, failBootstrap() { rejectBootstrap = true; }, timeout() { finishProbe = false; }, changeSubscription(plan) { subscription = plan; } };
}

test('renders reviewed daily plist bytes with absolute argv, escaped strings and one daily trigger', bounded, async () => {
  const input = { label:'dev.sutura.deps-triage', root:'/work/Sutura & Co', node:'/opt/node/bin/node', path:'/opt/node/bin:/usr/bin:/bin',
    token:'test-token', args:['/opt/node/bin/node','/work/Sutura & Co/scripts/deps-triage.mjs','run','--all','--pilot'],
    stdout:'/logs/out.log', stderr:'/logs/err.log', hour:9, minute:5 };
  assert.equal(renderPlist(input), await readFile(new URL('./__fixtures__/deps-triage/schedule.plist', import.meta.url), 'utf8'));
});

test('requires a current matching passing probe, verifies installation, and removes only its job', bounded, async t => {
  const f = await fixture(t);
  await assert.rejects(f.run('install'), /schedule probe[\s\S]*claude/i);
  assert.equal((await f.run('probe')).ok, true);
  assert.equal(f.jobs.size, 0);
  assert.equal(f.engineCalls.length, 2);
  assert.equal(f.engineCalls[0].options.env.ANTHROPIC_API_KEY, undefined);
  const argv = f.engineCalls[1].argv;
  assert.ok(argv.includes('--restricted'));
  assert.equal(argv[argv.indexOf('--max-budget-usd') + 1], '0.25');
  assert.equal(argv[argv.indexOf('--tools') + 1], '');
  assert.equal((await f.run('install')).ok, true);
  const plist = join(f.agentsDir,'dev.sutura.deps-triage.plist');
  assert.equal((await stat(plist)).mode & 0o777, 0o644);
  assert.equal((await f.run('status')).loaded, true);
  assert.equal((await f.run('install')).ok, true);
  assert.equal(f.calls.filter(a => a[0] === 'bootstrap').length, 2);
  assert.equal((await f.run('uninstall')).ok, true);
  await assert.rejects(stat(plist), { code: 'ENOENT' });
  assert.equal(f.jobs.size, 0);
  f.advance(7);
  await assert.rejects(f.run('install'), /schedule probe/i);
});

test('preserves unowned files, loaded jobs, changed plists and replacement job identities', bounded, async t => {
  const f = await fixture(t);
  await f.run('probe');
  const label = 'dev.sutura.deps-triage';
  const plist = join(f.agentsDir,label + '.plist');
  await writeFile(plist, 'existing');
  await assert.rejects(f.run('install'), /owner|owned|exists|collision/i);
  assert.equal(await readFile(plist,'utf8'), 'existing');
  await rm(plist);
  const target = 'gui/501/' + label;
  f.jobs.set(target,{path:plist,token:'unrelated'});
  await assert.rejects(f.run('install'), /owner|owned|exists|collision/i);
  assert.equal(f.jobs.get(target).token,'unrelated');
  f.jobs.delete(target);
  await f.run('install');
  const job = f.jobs.get(target);
  f.jobs.set(target,{...job,token:'replacement'});
  await assert.rejects(f.run('uninstall'), /owner|identity|mismatch/i);
  assert.equal(f.jobs.get(target).token,'replacement');
  f.jobs.set(target,job);
  await writeFile(plist,'changed');
  await assert.rejects(f.run('uninstall'), /changed|owner|identity|mismatch/i);
  assert.equal(await readFile(plist,'utf8'),'changed');
  assert.equal(f.jobs.size,1);
});

test('failed bootstrap rolls back its own plist, a stale setting change requires a fresh probe, and timeout removes one-shot job', bounded, async t => {
  const f = await fixture(t);
  await f.run('probe');
  f.config.engine.bin = 'another-cli';
  await assert.rejects(f.run('install'), /schedule probe/i);
  f.config.engine.bin = 'claude';
  f.failBootstrap();
  await assert.rejects(f.run('install'), /bootstrap refused/);
  await assert.rejects(stat(join(f.agentsDir,'dev.sutura.deps-triage.plist')), {code:'ENOENT'});
  const g = await fixture(t);
  g.timeout();
  const result = await g.run('probe');
  assert.equal(result.ok,false);
  assert.equal(g.jobs.size,0);
  await assert.rejects(g.run('install'), /schedule probe/i);
});

test('notification title and body are arguments; delivery failure leaves pass results available', bounded, async () => {
  let sent;
  const result = await notifyPass({ title:'T " or', message:'A $() value' }, {platform:'darwin',exec:async (bin,args) => { sent = {bin,args}; throw Error('delivery unavailable'); }});
  assert.equal(sent.bin,'/usr/bin/osascript');
  assert.deepEqual(sent.args.slice(-3),['--','T " or','A $() value']);
  assert.equal(result.ok,false);
});

test('a different account cannot invoke the paid-cap probe and a consumed request cannot be replayed', bounded, async t => {
  const f = await fixture(t);
  f.changeSubscription('pro');
  assert.equal((await f.run('probe')).ok, false);
  assert.deepEqual(f.engineCalls.map(call => call.argv[0]), ['auth']);
  const receipt = JSON.parse(await readFile(join(f.stateDir,'schedule-probe-pending.json')));
  const request = join(f.stateDir,'schedule-probes',receipt.token,'request.json');
  await assert.rejects(probeChild(request,{root:f.root,stateDir:f.stateDir,token:receipt.token,now:() => new Date(Date.UTC(2026,11,11)),exec:() => { throw Error('Unexpected engine invocation'); }}),{code:'EEXIST'});
  assert.equal(f.jobs.size, 0);
});

test('status distinguishes a clean uninstalled schedule from a missing owned job or plist', bounded, async t => {
  const f = await fixture(t);
  const initial = await f.run('status');
  assert.equal(initial.ok, true);
  assert.equal(initial.owned, false);
  await f.run('probe');
  await f.run('install');
  const target = 'gui/501/dev.sutura.deps-triage';
  const job = f.jobs.get(target);
  f.jobs.delete(target);
  const unloaded = await f.run('status');
  assert.equal(unloaded.ok, false);
  assert.match(unloaded.reason, /job is not loaded/);
  assert.equal(unloaded.plistPresent, true);
  f.jobs.set(target, job);
  await rm(job.path);
  const missingFile = await f.run('status');
  assert.equal(missingFile.ok, false);
  assert.match(missingFile.reason, /plist is missing/);
  assert.equal(missingFile.loaded, true);
});
