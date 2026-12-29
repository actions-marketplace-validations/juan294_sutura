// The integration fixture executes this script only in its independent local clone.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git('config', '--local', '--get', 'sutura.fixtureEngine') !== 'true' || !git('symbolic-ref', '--short', 'HEAD').startsWith('deps/')) {
  throw Error('Expected the disposable dependency triage fixture');
}
const { updates, scenario } = JSON.parse(process.argv[2]);
const outcomes = [];
for (const update of updates) {
  if (scenario === 'declined' || scenario === 'missing-citation') {
    const citedPath = scenario === 'declined' ? 'docs/decisions/hold.md' : 'docs/decisions/missing.md';
    outcomes.push({ key: update.key, outcome: 'declined', commits: [], reason: 'The fixture decision holds this major.', citedPath });
    continue;
  }
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const entry = lock.packages['node_modules/' + update.name];
  if (!entry) throw Error('Unknown fixture dependency');
  entry.version = update.version;
  writeFileSync('package-lock.json', JSON.stringify(lock));
  git('add', '--', 'package-lock.json');
  git('commit', '-m', 'Update ' + update.name);
  outcomes.push({ key: update.key, outcome: 'applied', commits: [git('rev-parse', 'HEAD')], reason: '' });
}
if (scenario === 'dirty') writeFileSync('dirty.txt', 'fixture change');
const profile = scenario === 'remote-budget' ? 'budget' : 'success';
const raw = JSON.parse(readFileSync(new URL('./engine-' + profile + '.json', import.meta.url), 'utf8'));
if (profile === 'success') {
  raw.structured_output = { updates: outcomes, notes: 'Fixture engine' };
  raw.result = JSON.stringify(raw.structured_output);
}
raw.total_cost_usd = 0;
process.stdout.write(JSON.stringify(raw));
