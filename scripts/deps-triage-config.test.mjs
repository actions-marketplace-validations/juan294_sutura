import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from './deps-triage-config.mjs';

const example = new URL('../docs/adoption/deps-triage-config.example.json', import.meta.url);

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'sutura-deps-config-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'config.json');
  const checkout = join(root, 'project');
  execFileSync('git', ['init', '--quiet', checkout]);
  execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'git@github.com:example/project.git']);
  const config = JSON.parse(await readFile(example, 'utf8'));
  config.repositories[0].checkout = checkout;
  config.worktreeRoot = join(root, 'candidates');
  const read = async () => {
    await writeFile(file, JSON.stringify(config));
    return loadConfig(file);
  };
  return { root, checkout, file, config, read };
}

test('the example identifies a real matching checkout and applies documented defaults', { timeout: 30000 }, async t => {
  const { config, checkout, read } = await fixture(t);
  assert.equal(config.repositories[0].slug, 'example/project');
  assert.equal((await read()).repositories[0].status, 'ready');
  for (const key of ['minAgeDays', 'maxMajorsPerRun', 'engine', 'budgets', 'worktreeRoot']) delete config[key];
  const normalized = await read();
  assert.equal(normalized.repositories[0].checkout, checkout);
  assert.equal(normalized.engine.bin, 'claude');
  assert.equal(normalized.engine.permissionMode, 'dontAsk');
  assert.deepEqual(normalized.budgets, { routineUsd: 5, majorUsd: 15, dailyUsd: 30 });
  assert.equal(normalized.minAgeDays, 3);
  assert.equal(normalized.maxMajorsPerRun, 1);
  assert.match(normalized.worktreeRoot, /\.local\/state\/sutura\/deps-triage\/worktrees$/u);
});

test('missing, wrong and nested checkouts are individually blocked', { timeout: 30000 }, async t => {
  const { root, config, checkout, read, file } = await fixture(t);
  const repo = config.repositories[0];
  const nested = join(checkout, 'subdirectory');
  await mkdir(nested);
  config.repositories.push(
    { ...repo, slug: 'example/missing', checkout: join(root, 'missing') },
    { ...repo, slug: 'example/other' },
    { ...repo, slug: 'example/nested', checkout: nested }
  );
  const { repositories } = await read();
  assert.equal(repositories[0].status, 'ready');
  for (const [index, blocked] of repositories.entries()) {
    if (index === 0) continue;
    assert.equal(blocked.status, 'blocked(checkout)');
    assert.ok(blocked.reason.includes(file));
    assert.ok(blocked.reason.includes(`repositories[${index}].checkout`));
  }
  assert.match(repositories[2].reason, /example\/project/u);
});

test('schema errors identify the config file and field', { timeout: 30000 }, async t => {
  const { config, read, file } = await fixture(t);
  for (const [key, edit] of [
    ['schemaVersion', c => delete c.schemaVersion],
    ['slug', c => c.repositories.push({ ...c.repositories[0], slug: 'Example/Project' })],
    ['slug', c => { c.repositories[0].slug = 'x/..'; }],
    ['integrationBranch', c => { c.repositories[0].integrationBranch = 'develop..head'; }],
    ['checkout', c => { c.repositories[0].checkout = '../relative'; }],
    ['install', c => { c.repositories[0].install = 'npm ci'; }],
    ['command', c => { c.repositories[0].gates[0].command = []; }],
    ['timeoutMinutes', c => { c.repositories[0].gates[0].timeoutMinutes = 0; }],
    ['name', c => { c.repositories[0].gates[0].name = '../log'; }],
    ['env', c => { c.repositories[0].env = { CI: true }; }],
    ['env', c => { c.repositories[0].env = { GITHUB_TOKEN: 'dummy' }; }],
    ['budgets.majorUsd', c => { c.budgets.majorUsd = -1; }],
    ['minAgeDays', c => { c.minAgeDays = -1; }],
    ['maxMajorsPerRun', c => { c.maxMajorsPerRun = 0.1; }],
    ['engine.maxTurns', c => { c.engine.maxTurns = 0; }],
    ['engine.allowedTools', c => { c.engine.allowedTools = 'Read'; }]
  ]) {
    const saved = structuredClone(config);
    edit(config);
    await assert.rejects(read, err => err.message.includes(file) && err.message.includes(key), key);
    Object.assign(config, saved);
  }
  await writeFile(file, '{');
  await assert.rejects(loadConfig(file), err => err.message.includes(file) && /JSON/u.test(err.message));
});

test('rejects worktree roots inside repositories through existing or prospective paths', { timeout: 30000 }, async t => {
  const { root, config, checkout, read } = await fixture(t);
  const otherCheckout = join(root, 'other');
  execFileSync('git', ['init', '--quiet', otherCheckout]);
  const link = join(root, 'alias');
  await symlink(checkout, link);
  for (const path of [checkout, join(link, 'future', 'nested'), join(import.meta.dirname, 'future'), join(otherCheckout, 'future')]) {
    config.worktreeRoot = path;
    await assert.rejects(read, /worktreeRoot/u);
  }
});

test('schedule settings and pilot thresholds have validated defaults and overrides',async t=>{
  const {config,read}=await fixture(t);
  const defaults=await read();
  assert.deepEqual(defaults.schedule,{label:'dev.sutura.deps-triage',hour:9,minute:0});
  assert.equal(defaults.pilot.thresholds.totalUsd,150);
  config.schedule={hour:23,minute:45,label:'dev.example.triage'};
  config.pilot={thresholds:{totalUsd:12,minIntegratedShare:0.75}};
  const normalized=await read();
  assert.equal(normalized.pilot.thresholds.totalUsd,12);
  assert.deepEqual(normalized.schedule,config.schedule);
  config.schedule.hour=24;
  await assert.rejects(read,/schedule.hour/);
});

test('Prisma engine downloads require a per-repository boolean and checksum verification', async t => {
  const {config,read} = await fixture(t);
  const repo = config.repositories[0];
  assert.equal((await read()).repositories[0].prismaEngineDownloads,false);
  repo.prismaEngineDownloads = true;
  assert.equal((await read()).repositories[0].prismaEngineDownloads,true);
  for (const invalid of ['true',1,null,{}]) {
    repo.prismaEngineDownloads = invalid;
    await assert.rejects(read,/repositories\[0\]\.prismaEngineDownloads/);
  }
  repo.prismaEngineDownloads = false;
  for (const key of ['PRISMA_ENGINES_MIRROR','PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING','PRISMA_BINARIES_MIRROR']) {
    repo.env = {[key]:'fixture'};
    await assert.rejects(read,/reserved environment variable/);
  }
});

test('only full local image IDs select a prepared worker', async t => {
  const {config, read} = await fixture(t);
  const repo = config.repositories[0];
  const image = 'sha256:' + 'b'.repeat(64);
  assert.equal((await read()).repositories[0].workerImage, undefined);
  repo.workerImage = image;
  assert.equal((await read()).repositories[0].workerImage, image);
  for (const invalid of ['node:latest', 'sha256:abc', null, image + '\n']) {
    repo.workerImage = invalid;
    await assert.rejects(read, /repositories\[0\]\.workerImage/u);
  }
});
