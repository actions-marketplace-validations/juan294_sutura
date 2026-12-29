import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { engineArgs, interpretEngine, engineEnv, buildPrompt } from './deps-triage-engine.mjs';

const capture = name => JSON.parse(readFileSync(new URL('./__fixtures__/deps-triage/engine-' + name + '.json', import.meta.url)));
test('uses the controller-only Claude Max session and exposes only the assigned worker', () => {
  const args = engineArgs({ config: {maxTurns: 14, allowedTools: ['Bash'], model: 'haiku'}, cap: 2, bridge: {command:'node', args:['bridge.mjs']}, prompt:'apply' });
  assert.ok(args.includes('--restricted') && args.includes('--strict-mcp-config'));
  assert.equal(args[args.indexOf('--tools') + 1], 'StructuredOutput');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__triage__exec,StructuredOutput');
  assert.equal(args[args.indexOf('--max-budget-usd') + 1], '2');
  const env = engineEnv({ HOME: '/tmp/test', USER:'owner', PATH:'/bin', GH_TOKEN:'private', ANTHROPIC_API_KEY:'private', CLAUDE_CODE_USE_BEDROCK:'1' });
  assert.deepEqual(Object.keys(env).filter(k => /TOKEN|API_KEY|BEDROCK/.test(k)), []);
  assert.match(buildPrompt([{key:'npm_and_yarn:dep@1.2.3'}]), /npm_and_yarn:dep@1.2.3/);
});
test('uses observed process, result and denial states', () => {
  assert.equal(interpretEngine(capture('budget'), 1, false).state, 'failed(budget)');
  assert.equal(interpretEngine(capture('schema-failure'), 1, false).state, 'failed(engine-output)');
  assert.equal(interpretEngine(capture('denial'), 0, false).state, 'failed(permission-denied)');
  assert.equal(interpretEngine(capture('success'), 0, false).state, 'failed(incomplete)');
  const ok = {...capture('success'), structured_output:{updates:[{key:'a'}],notes:''}};
  assert.deepEqual(interpretEngine(ok,0,true).outcomes, [{key:'a'}]);
  assert.equal(interpretEngine(ok,1,true).state,'failed(engine-output)');
});
test('the broker rejects unknown arguments and only dispatches the worker argv', async () => {
  const { workerRequest } = await import('./deps-triage-engine.mjs');
  const seen = [];
  const execute = async (...args) => {seen.push(args);return {code:0,stdout:'fixture',stderr:''};};
  const request = (args,name='exec') => workerRequest({id:1,method:'tools/call',params:{name,arguments:args}},execute);
  assert.equal((await request({argv:['true'],hostPath:'/tmp'})).error.code,-32602);
  assert.equal((await request({argv:['true']},'host')).error.code,-32602);
  assert.deepEqual(seen,[]);
  assert.equal((await request({argv:['true']})).result.isError,false);
  assert.deepEqual(seen,[[['true'],{cwd:'/work/repo',timeoutMs:120_000}]]);
});

test('a repository gate can exceed two minutes in the engine worker', async () => {
  const {workerRequest} = await import('./deps-triage-engine.mjs');
  let limit;
  const r = await workerRequest({id:3,method:'tools/call',params:{name:'exec',arguments:{argv:['npm','test']}}},
    async (argv,opts) => { limit=opts.timeoutMs;return {code:0,stdout:'',stderr:''}; },60*60_000);
  assert.equal(limit,60*60_000);
  assert.equal(r.result.isError,false);
  assert.match(buildPrompt([]),/controller runs the full gates/i);
});

test('major prompt instructs one bounded migration and the major schema admits a cited decline', () => {
  const update = { key: 'npm_and_yarn:tool@7.0.0', class: 'major' };
  const major = buildPrompt([update], 'major');
  assert.match(major, /migration notes|changelog/i);
  assert.match(major, /decision records|dependency policy/i);
  assert.match(major, /declined/);
  assert.match(major, /citedPath/);
  assert.match(major, /limited to|only the changes|scope/i);
  const schema = runClass => {
    const argv = engineArgs({ config: { maxTurns: 3 }, cap: 1, prompt: major, bridge: {}, runClass });
    return JSON.parse(argv[argv.indexOf('--json-schema') + 1]);
  };
  assert.doesNotMatch(JSON.stringify(schema('routine')), /declined|citedPath/);
  const variants = schema('major').properties.updates.items.anyOf;
  const decline = variants.find(item => item.properties.outcome.enum.includes('declined'));
  assert.ok(decline.required.includes('reason') && decline.required.includes('citedPath'));
  assert.deepEqual(decline.properties.outcome.enum, ['declined']);
  assert.ok(variants.some(item => item.properties.outcome.enum.includes('applied')));
});

test('the tool explains a destroyed timed-out worker to the engine', async () => {
  const {workerRequest} = await import('./deps-triage-engine.mjs');
  const response = await workerRequest({id:1,method:'tools/call',params:{name:'exec',arguments:{argv:['test']}}},
    async () => ({code:null,timedOut:true,stdout:'partial check',stderr:''}));
  const output = JSON.parse(response.result.content[0].text);
  assert.equal(output.timedOut,true);
  assert.match(output.stderr,/timed out/);
  assert.equal(output.stdout,'partial check');
});

test('engine qualification recognizes only the PATH claude or its canonical equivalent', async t => {
  const {mkdtemp,writeFile,symlink,rm} = await import('node:fs/promises');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(),'triage-cli-identity-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const executable = join(dir,'versioned-cli');
  await writeFile(executable,'fixture',{mode:0o700});
  await symlink(executable,join(dir,'claude'));
  await writeFile(join(dir,'fixture-engine'),'fixture',{mode:0o700});
  const {claudeExecutable} = await import('./deps-triage-engine.mjs');
  const canonical = await claudeExecutable('claude',dir);
  assert.ok(canonical?.endsWith('/versioned-cli'));
  assert.equal(await claudeExecutable(executable,dir),canonical);
  assert.equal(await claudeExecutable(join(dir,'fixture-engine'),dir),null);
});

test('explicit rate limits and provider outages are operational while budget exhaustion remains substantive', () => {
  for (const status of [429,500,502,503,504]) {
    const verdict = interpretEngine({api_error_status:status,is_error:true,subtype:'error_during_execution'},1,false);
    assert.equal(verdict.attemptChargeable,false);
    assert.match(verdict.reason,new RegExp(String(status)));
  }
  assert.notEqual(interpretEngine(capture('budget'),1,false).attemptChargeable,false);
});
