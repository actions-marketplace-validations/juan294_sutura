import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const fixture = file => readFile(new URL('./__fixtures__/deps-triage/' + file, import.meta.url), 'utf8');
const page = nodes => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
const save = (path, record) => writeFile(path, JSON.stringify(record), { mode: 0o600, flag: 'wx' });

// The caller owns a disposable directory. Git only reads the local checkout and its configured origin.
export async function historyFixture(root, count) {
  const state = join(root, '.sutura', 'deps-triage');
  await mkdir(join(state, 'runs'), { recursive: true, mode: 0o700 });
  const repositories = Array.from({ length: 10 }, (_, i) => ({
    slug: 'example/project-' + i, checkout: join(root, 'project-' + i), integrationBranch: 'develop',
    gates: [{ name: 'syntax', command: ['node', '--check', 'index.mjs'], timeoutMinutes: 1 }],
  }));
  for (const { checkout, slug } of repositories) {
    execFileSync('git', ['init', '-q', checkout]);
    execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/' + slug + '.git']);
  }
  await save(join(state, 'config.json'), {
    schemaVersion: 'sutura-deps-triage-config-v1', worktreeRoot: join(root, 'candidates'), repositories,
  });
  await save(join(state, 'updates.json'), { processed: [], repositories: {} });
  const key = 'npm_and_yarn:ink@8.0.0';
  for (let i = 0; i < count; i++) {
    const runId = '20261209T120000Z-00000000-0000-4000-8000-' + String(i).padStart(12, '0');
    const directory = join(state, 'runs', runId);
    await mkdir(directory, { mode: 0o700 });
    await save(join(directory, 'run.json'), {
      runId, repository: repositories[i % repositories.length].slug, state: 'candidate-ready',
      updates: [{ key }], outcomes: [{ key, outcome: i % 2 ? 'applied' : 'applied-with-fix' }],
    });
  }
  const pull = JSON.parse(await fixture('gh-pr-list.json')).at(-1);
  const message = await fixture('commit-single.txt');
  const gh = async args => {
    const repository = args.includes('oid=' + pull.headRefOid)
      ? { object: { oid: pull.headRefOid, message, statusCheckRollup: { contexts: page(pull.statusCheckRollup) } } }
      : { pullRequests: page([{ ...pull, author: { __typename: 'Bot', login: 'dependabot' } }]) };
    return JSON.stringify({ data: { repository } });
  };
  return { state, repositories, key, deps: { root, gh, now: () => new Date('2026-12-10T12:00:00Z') } };
}
