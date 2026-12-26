// Build core and the CLI in both checkouts. Pass the audit checkout as the first argument.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { mock } from 'node:test';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const hash = data => createHash('sha256').update(data).digest('hex');
const median = values => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const root = await mkdtemp(join(tmpdir(), 'sutura-assess-measure-'));
const workflows = join(root, '.github/workflows');
const audit = process.argv[2] ?? process.env.SUTURA_AUDIT;
const lock = 'lockfileVersion: "9.0"\nimporters: { .: {} }\npackages:\n'
  + Array.from({ length: 4000 }, (_, i) => `  pkg${i}@1.0.0: {}\n`).join('');

async function load(tree) {
  const cli = resolve(tree, 'packages/cli');
  const bin = join(cli, 'dist/bin.js');
  const digest = hash(await readFile(bin));
  // Node runs the original TypeScript with the workspace's built core.
  const hook = registerHooks({
    resolve(name, context, next) {
      return next(name === './args.js' && context.parentURL?.endsWith('/cli/src/assess.ts') ? './args.ts' : name, context);
    },
  });
  let assessRepository;
  try {
    ({ assessRepository } = await import(join(cli, 'src/assess.ts')));
  } finally { hook.deregister(); }
  const { RUNTIME_SUPPORT_CONTRACT } = await import(resolve(tree, 'packages/core/dist/index.js'));
  const target = {
    kind: 'packaged-runtime', packageVersion: '0.3.9', runtimeContractVersion: RUNTIME_SUPPORT_CONTRACT,
    packageTreeDigest: 'c'.repeat(64), resolvedFromPackageTreeDigest: 'c'.repeat(64),
  };
  return { bin, digest, assessRepository, target, requireCore: createRequire(resolve(tree, 'packages/core/package.json')) };
}

async function sample(build, jobs, processRun) {
  const start = performance.now();
  const output = processRun
    ? execFileSync(process.execPath, [build.bin, 'assess', root, '--json'], { encoding: 'utf8' })
    : await build.assessRepository(root, { target: build.target });
  const ms = performance.now() - start;
  const report = processRun ? JSON.parse(output) : output;
  const elapsed = report.bounds.observed.elapsedMs;
  assert(report.complete, JSON.stringify(report.warnings));
  assert.equal(report.jobs.length, jobs);
  delete report.bounds.observed.elapsedMs;
  for (const job of report.jobs) {
    assert.equal(job.support, 'candidate-supported', job.reason);
    assert(Number.isFinite(Date.parse(job.observation.observedAt)));
    delete job.observation.observedAt;
    if (processRun) {
      assert.equal(job.target.packageTreeDigest, build.digest);
      assert.equal(job.target.resolvedFromPackageTreeDigest, build.digest);
      delete job.target.packageTreeDigest;
      delete job.target.resolvedFromPackageTreeDigest;
    }
  }
  return { report, ms, elapsed };
}

async function measure(builds, jobs, processRun) {
  const count = processRun ? 3 : 6;
  const samples = builds.map(() => []);
  const mode = processRun ? 'process' : 'source';
  let expected;
  const order = [...samples.keys()];
  for (let pair = 0; pair < count; pair++) {
    for (const index of pair % 2 ? order.toReversed() : order) {
      const { report, ms, elapsed } = await sample(builds[index], jobs, processRun);
      expected ??= report;
      assert.deepEqual(report, expected);
      if (processRun || pair > 0) samples[index].push(ms);
      console.log(JSON.stringify({ jobs, mode, pair, index, ms, elapsed, digest: report.scopeDigest }));
    }
  }
  const times = samples.map(median);
  console.log({ jobs, mode, times, outputSha256: hash(JSON.stringify(expected)), speedup: times[0] / times.at(-1) });
  if (builds.length === 1) return true;
  if (jobs === 1) return times[1] <= times[0] * 1.1;
  return processRun ? times[1] < times[0] : times[1] * 5 <= times[0];
}

function workflow(jobs) {
  return 'jobs:\n' + Array.from({ length: jobs }, (_, i) => `  unit${i}:\n    steps: [{ run: pnpm test }]\n`).join('');
}

try {
  assert.equal(Buffer.byteLength(lock), 78_944);
  console.log(process.version, root, 'lock SHA-256', hash(lock));
  await mkdir(workflows, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'test', engines: { node: '>=22' }, scripts: { test: 'vitest run' } }));
  await writeFile(join(root, 'pnpm-lock.yaml'), lock);
  const builds = [];
  if (audit) builds.push(await load(audit));
  else console.warn('Candidate only. Pass the built audit checkout to check speedups.');
  builds.push(await load(resolve(import.meta.dirname, '..')));
  for (const build of builds) {
    console.log(build.bin, build.digest);
    assert.deepEqual(build.target, builds[0].target);
  }
  const missed = [];
  for (const jobs of [1, 10]) {
    await writeFile(join(workflows, 'ci.yml'), workflow(jobs));
    for (const processRun of [false, true]) {
      if (!await measure(builds, jobs, processRun)) missed.push({ jobs, processRun });
    }
  }
  // Count exact lock parses separately. Instrumentation must stay outside the timed pairs.
  for (const build of builds) {
    const { Parser } = build.requireCore('yaml');
    const parse = mock.method(Parser.prototype, 'parse');
    try {
      const report = await build.assessRepository(root, { target: build.target });
      assert.equal(report.jobs.length, 10);
      const count = parse.mock.calls.filter(call => call.arguments[0] === lock).length;
      console.log(build.bin, 'lock parses for ten jobs', count);
      assert.equal(count, build === builds.at(-1) ? 1 : 10);
    } finally { parse.mock.restore(); }
  }
  // Repeat the audit's large input on the candidate. A full historical timing run can exceed a minute.
  for (const files of [2, 4]) {
    for (let i = 0; i < files; i++) await writeFile(join(workflows, i ? `ci${i}.yml` : 'ci.yml'), workflow(128));
    const { ms, elapsed, report } = await sample(builds.at(-1), files * 128, false);
    assert.deepEqual(report.jobs.map(job => job.scope.jobKey), Array.from({ length: files * 128 }, (_, i) => 'unit' + i % 128));
    console.log(JSON.stringify({ jobs: files * 128, ms, elapsed, digest: report.scopeDigest }));
  }
  assert.deepEqual(missed, [], 'Assessment timing targets missed');
} finally { await rm(root, { force: true, recursive: true }); }
