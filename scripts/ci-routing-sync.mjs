// Explicit local distribution and read-only drift detection. No GitHub API,
// repository variable, provider, publication or installation side effect by default.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { protectedLoaderScript } from './ci-routing-workflow-v2.mjs';

const sourceDirectory = dirname(fileURLToPath(import.meta.url));
const files = ['ci-routing-v2.mjs', 'ci-routing-workflow-v2.mjs'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const owner = 'sutura';
// SHA-256 of each loader text Sutura shipped before the current one, without its
// final newline. Add the outgoing hash here whenever protectedLoaderScript changes.
const earlierLoaders = new Set(['07599e1873683ce30a8da3e55134632704dd01c40334639cd8cbc66d98d03936']);

function regularTarget(root, relative) {
  let path = root;
  const parts = relative.split('/');
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    let stat;
    try { stat = lstatSync(path); }
    catch (error) { if (error.code === 'ENOENT') return path; throw error; }
    if (stat.isSymbolicLink()) throw new Error(`refusing symlink routing target: ${relative}`);
    if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) throw new Error(`routing target is not a regular path: ${relative}`);
  }
  return path;
}

function replaceFile(path, bytes) {
  const temporary = `${path}.sutura-${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, bytes, { flag: 'wx' });
    renameSync(temporary, path);
  } finally { rmSync(temporary, { force: true }); }
}

// Workflows carry a literal copy of the loader, so current modules alone do not
// prove that a workflow runs the current loader.
function staleLoaders(file, text) {
  if (!text.includes('ci-routing-v2.mjs')) return [];
  const document = parseDocument(text);
  if (document.errors.length) throw new Error(`${file}: workflow is not valid YAML: ${document.errors[0].message}`);
  const stale = [];
  for (const [job, { steps = [] }] of Object.entries(document.toJS().jobs ?? {})) {
    for (const [index, { run }] of steps.entries()) {
      if (typeof run !== 'string' || !run.includes('/ci-routing-v2.mjs" --base')) continue;
      const wanted = protectedLoaderScript({ policyChecks: run.includes('SUTURA_POLICY') });
      if (run.trimEnd() === wanted.trimEnd()) continue;
      const { range } = document.getIn(['jobs', job, 'steps', index, 'run'], true);
      stale.push({ job, range, wanted, known: earlierLoaders.has(digest(run.trimEnd())) });
    }
  }
  return stale;
}

function inspectWorkflows(root) {
  const directory = join(root, '.github/workflows');
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(name => /\.ya?ml$/.test(name)).sort().map(name => {
    const file = `.github/workflows/${name}`;
    const path = regularTarget(root, file);
    const text = readFileSync(path, 'utf8');
    return { file, path, text, stale: staleLoaders(file, text) };
  }).filter(workflow => workflow.stale.length);
}

function replaceLoaders({ file, text, stale }) {
  const unknown = stale.find(loader => !loader.known);
  if (unknown) throw new Error(`${file}: job ${unknown.job} has an unknown loader; compare it with scripts/ci-routing-workflow-v2.mjs before installation`);
  let result = text;
  // Replace from the end of the file so that earlier source ranges stay valid.
  for (const { range: [start, end], wanted } of [...stale].reverse()) {
    const line = text.slice(text.lastIndexOf('\n', start) + 1);
    const indent = ' '.repeat(line.match(/^\s*(?:- )?/)[0].length + 2);
    const body = wanted.trimEnd().split('\n').map(row => row && indent + row).join('\n');
    result = `${result.slice(0, start)}${wanted.endsWith('\n') ? '|' : '|-'}\n${body}\n${result.slice(end)}`;
  }
  if (staleLoaders(file, result).length) throw new Error(`${file}: loader replacement did not produce the canonical loader`);
  return result;
}

export function syncRouting({ root, install = false }) {
  root = realpathSync(root);
  for (const relative of ['.github/ci-cadence.json', '.github/sutura-routing.json', ...files.map(file => `scripts/${file}`)]) regularTarget(root, relative);
  const policyPath = join(root, '.github/ci-cadence.json');
  if (!existsSync(policyPath)) throw new Error('existing cadence policy required; standard CI repositories are outside this migration');
  const policy = JSON.parse(readFileSync(policyPath, 'utf8'));
  if (!policy || typeof policy.repository !== 'string') throw new Error('invalid cadence policy repository');
  const markerPath = join(root, '.github/sutura-routing.json');
  const marker = existsSync(markerPath) ? JSON.parse(readFileSync(markerPath, 'utf8')) : undefined;
  if (marker && (marker.owner !== owner || marker.schemaVersion !== 2)) throw new Error('routing ownership marker is invalid');
  const entries = files.map(file => {
    const source = readFileSync(join(sourceDirectory, file));
    const path = join(root, 'scripts', file);
    const actual = existsSync(path) ? digest(readFileSync(path)) : null;
    return { file, path, source, expected: digest(source), actual };
  });
  const expectedMarker = { schemaVersion: 2, owner, files: Object.fromEntries(entries.map(entry => [`scripts/${entry.file}`, entry.expected])) };
  const workflows = inspectWorkflows(root);
  if (install) {
    // A first install may adopt identical bytes, but never overwrite unrelated
    // pre-existing code merely because it has the expected filename.
    if (!marker && entries.some(entry => entry.actual && entry.actual !== entry.expected)) throw new Error('refusing to overwrite unowned routing code');
    const replacements = workflows.map(workflow => ({ path: workflow.path, text: replaceLoaders(workflow) }));
    mkdirSync(join(root, 'scripts'), { recursive: true });
    for (const entry of entries) replaceFile(entry.path, entry.source);
    for (const { path, text } of replacements) replaceFile(path, text);
    replaceFile(markerPath, `${JSON.stringify(expectedMarker, null, 2)}\n`);
  }
  const differences = entries.filter(entry => !install && entry.actual !== entry.expected).map(({ file, expected, actual }) => ({ file, expected, actual }));
  if (!install) differences.push(...workflows.flatMap(({ file, stale }) => stale.map(({ job }) => ({ file, job, reason: 'embedded loader differs from the canonical loader' }))));
  if (!install && JSON.stringify(marker) !== JSON.stringify(expectedMarker)) differences.push({ file: '.github/sutura-routing.json', reason: 'ownership or pinned source fingerprint differs' });
  return { repository: policy.repository, ok: differences.length === 0, differences };
}

if (process.argv[1] && realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), install = args.includes('--install');
  const roots = args.filter(arg => !arg.startsWith('--'));
  if (!roots.length || args.some(arg => arg.startsWith('--') && !['--check', '--install'].includes(arg)) || (install && args.includes('--check'))) {
    console.error('Usage: node scripts/ci-routing-sync.mjs --check ROOT... | --install ROOT...'); process.exitCode = 1;
  } else {
    for (const root of roots) {
      try { const result = syncRouting({ root: resolve(root), install }); console.log(JSON.stringify(result)); if (!result.ok) process.exitCode = 1; }
      catch (error) { console.error(`${root}: ${error.message}`); process.exitCode = 1; }
    }
  }
}
