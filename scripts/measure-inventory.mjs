// Run from the candidate and pass the pre-change checkout. Never read a user's triage state.
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { main } from './deps-triage.mjs';
import { historyFixture } from './deps-triage-history-fixture.mjs';

if (!process.argv[2]) throw Error('Pass the audit checkout as the first argument');
const { main: baseline } = await import(resolve(process.argv[2], 'scripts/deps-triage.mjs'));

async function contents(directory, previous) {
  const values = [];
  for (const file of (await readdir(directory)).filter(name => !previous?.includes(name))) {
    const path = join(directory, file);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    const bytes = await readFile(path, 'utf8');
    if (!previous) assert.equal(file, JSON.parse(bytes).repository.replace('/', '__') + '.json');
    values.push(bytes);
  }
  return values.sort();
}

async function measure(count) {
  const root = await mkdtemp(join(tmpdir(), 'sutura-inventory-'));
  console.log('disposable inventory', root);
  try {
    const { state, repositories, deps, key } = await historyFixture(root, count);
    const enrolled = repositories.slice(0, 3).map(repo => repo.slug);
    const pilotId = '00000000-0000-4000-8000-000000000001';
    await writeFile(join(state, 'pilot.json'), JSON.stringify({
      pilotId, repositories: enrolled, startAt: '2026-12-01T00:00:00Z', endAt: '2026-12-22T00:00:00Z',
      thresholds: { maxSafetyEvents: 0, minIntegratedShare: 0.5, maxMeanUsd: 10, totalUsd: 150 },
      budgets: { dailyUsd: 30, routineUsd: 5, majorUsd: 15 },
      baseline: enrolled.map(repository => ({ repository, inventory: { repository, status: 'ok' }, closed: [] })),
    }), { mode: 0o600, flag: 'wx' });
    const daily = join(state, 'inventory', '2026-12-10');
    const pilot = join(state, 'pilot-inventories', pilotId);
    const samples = [[], []];
    let expected;
    for (let pair = 0; pair <= 7; pair++) {
      for (const index of pair % 2 ? [1, 0] : [0, 1]) {
        const previous = expected ? await readdir(pilot) : [];
        if (expected) await rm(daily, { recursive: true });
        const lines = [];
        const start = performance.now();
        const code = await [baseline, main][index](['inventory'], { ...deps, output: line => lines.push(line) });
        const elapsed = performance.now() - start;
        if (pair) samples[index].push(elapsed);
        const result = { lines, code, daily: await contents(daily), pilot: await contents(pilot, previous) };
        assert.equal(code, 0);
        assert.equal(result.daily.length, 10);
        assert.equal(result.pilot.length, 3);
        assert.equal(lines.filter(line => line.includes(key + ' pending candidate')).length, count ? 10 : 0);
        expected ??= result;
        assert.deepEqual(result, expected);
      }
    }
    const gh = args => {
      if (args.includes('name=project-9')) throw Error('GitHub unavailable');
      return deps.gh(args);
    };
    async function partial(run) {
      const previous = await readdir(pilot);
      const lines = [];
      await rm(daily, { recursive: true });
      const code = await run(['inventory'], { ...deps, gh, output: line => lines.push(line) });
      assert.equal(code, 0);
      assert.match(lines.at(-1), /blocked\(inventory\).*GitHub unavailable/u);
      return { lines, code, daily: await contents(daily), pilot: await contents(pilot, previous) };
    }
    assert.deepEqual(await partial(main), await partial(baseline));
    const medians = samples.map(values => values.toSorted((a, b) => a - b)[3]);
    console.log(JSON.stringify({ count, samples, medians, speedup: medians[0] / medians[1],
      hash: hash('sha256', JSON.stringify(expected)) }));
  } finally { await rm(root, { recursive: true, force: true }); }
}

for (const count of [0, 100, 1000]) await measure(count);
