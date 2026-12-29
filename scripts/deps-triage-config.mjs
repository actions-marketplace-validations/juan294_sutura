import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const schema = 'sutura-deps-triage-config-v1';
const defaultRoot = '~/.local/state/sutura/deps-triage/worktrees';
const projectRoot = resolve(import.meta.dirname, '..');
const slugPattern = /^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/iu;
const reservedEnv = /^(?:GIT_|GH_|GITHUB_|PRISMA_(?:BINARIES_MIRROR|ENGINES_MIRROR|ENGINES_CHECKSUM_IGNORE_MISSING)$|SSH_|CLAUDE_|ANTHROPIC_|DYLD_|LD_|PATH$|HOME$|USER$|SHELL$|TMPDIR$|NODE_OPTIONS$|BASH_ENV$|ENV$)/iu;

function requireField(condition, key, description) {
  if (!condition) throw new Error(`${key}: ${description}`);
}

function record(value, key) {
  requireField(value !== null && typeof value === 'object' && !Array.isArray(value), key, 'expected an object');
  return value;
}

function string(value, key) {
  requireField(typeof value === 'string' && value.trim() !== '' && !value.includes('\0'), key, 'expected a nonempty string without NUL');
  return value;
}

function number(value, key, { min, integer = false }) {
  requireField(Number.isFinite(value) && value >= min && (!integer || Number.isSafeInteger(value)), key,
    `expected a finite ${integer ? 'integer' : 'number'} of at least ${min}`);
  return value;
}

function list(value, key, { empty = false } = {}) {
  requireField(Array.isArray(value) && (empty || value.length > 0), key, 'expected a list of strings');
  return value.map((entry, i) => string(entry, `${key}[${i}]`));
}

function unique(seen, value, key) {
  requireField(!seen.has(value), key, `duplicate value ${value}`);
  seen.add(value);
}

function normalizeRepo(raw, index, seen) {
  const key = `repositories[${index}]`;
  const repo = record(raw, key);
  const slug = string(repo.slug, `${key}.slug`);
  requireField(slugPattern.test(slug) && !['.', '..'].includes(slug.split('/')[1]), `${key}.slug`, 'expected a GitHub owner/name');
  unique(seen, slug.toLowerCase(), `${key}.slug`);
  const checkout = string(repo.checkout, `${key}.checkout`);
  requireField(isAbsolute(checkout), `${key}.checkout`, 'expected an absolute path');
  const integrationBranch = string(repo.integrationBranch, `${key}.integrationBranch`);
  requireField(!integrationBranch.startsWith('-') && integrationBranch !== 'HEAD', `${key}.integrationBranch`, 'invalid branch name');
  requireField(Array.isArray(repo.gates) && repo.gates.length > 0, `${key}.gates`, 'expected at least one gate');
  const gateNames = new Set();
  const gates = repo.gates.map((item, i) => {
    const field = `${key}.gates[${i}]`;
    const gate = record(item, field);
    const name = string(gate.name, `${field}.name`);
    requireField(/^[a-z\d][\w .:-]*$/iu.test(name), `${field}.name`, 'expected a log filename without a directory');
    unique(gateNames, name.toLowerCase(), `${field}.name`);
    return { name, command: list(gate.command, `${field}.command`), timeoutMinutes: number(gate.timeoutMinutes, `${field}.timeoutMinutes`, { min: Number.EPSILON }) };
  });
  const env = repo.env === undefined ? {} : record(repo.env, `${key}.env`);
  for (const [name, value] of Object.entries(env)) {
    requireField(/^[a-z_][\w]*$/iu.test(name) && !reservedEnv.test(name), `${key}.env.${name}`, 'invalid or reserved environment variable');
    requireField(typeof value === 'string' && !value.includes('\0'), `${key}.env.${name}`, 'expected a string without NUL');
  }
  const install = repo.install === undefined ? {} : { install: list(repo.install, `${key}.install`) };
  const prismaEngineDownloads = repo.prismaEngineDownloads === undefined ? false : repo.prismaEngineDownloads;
  requireField(typeof prismaEngineDownloads === 'boolean', `${key}.prismaEngineDownloads`, 'expected a boolean');
  const {workerImage} = repo;
  if (workerImage !== undefined) {
    requireField(typeof workerImage === 'string' && workerImage.length === 71 && /^sha256:[a-f0-9]{64}$/u.test(workerImage),
      `${key}.workerImage`, 'expected a full local Docker image ID');
  }
  return { slug, checkout, integrationBranch, ...install, gates, env, prismaEngineDownloads, workerImage };
}

function normalizeEngine(raw) {
  const engine = record(raw, 'engine');
  const permissionMode = engine.permissionMode === undefined ? 'dontAsk' : engine.permissionMode;
  requireField(permissionMode === 'dontAsk', 'engine.permissionMode', 'expected dontAsk for unattended triage');
  return {
    bin: string(engine.bin === undefined ? 'claude' : engine.bin, 'engine.bin'),
    ...(engine.model === undefined ? {} : { model: string(engine.model, 'engine.model') }),
    permissionMode,
    allowedTools: list(engine.allowedTools === undefined ? [] : engine.allowedTools, 'engine.allowedTools', { empty: true }),
    disallowedTools: list(engine.disallowedTools === undefined ? [] : engine.disallowedTools, 'engine.disallowedTools', { empty: true }),
    maxTurns: number(engine.maxTurns === undefined ? 30 : engine.maxTurns, 'engine.maxTurns', { min: 1, integer: true })
  };
}

// A new worktree root need not exist yet. Resolve its existing parents,
// including symlinks, before comparing it with the checkouts.
async function existingEntry(path) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

async function canonicalPath(path) {
  if (await existingEntry(path)) return realpath(path);
  return join(await canonicalPath(dirname(path)), basename(path));
}

async function checkWorktreeLocation(path) {
  // A checkout need not be enrolled in the pilot (including the primary
  // Sutura checkout when this script runs from a linked worktree).
  for (let dir = path; ; dir = dirname(dir)) {
    const info = await existingEntry(dir);
    if (info) {
      requireField(info.isDirectory(), 'worktreeRoot', `expected a directory at ${dir}`);
      const gitEntry = await existingEntry(join(dir, '.git'));
      requireField(!gitEntry, 'worktreeRoot', `must be outside checkout ${dir}`);
    }
    if (dir === dirname(dir)) return;
  }
}

function isWithin(path, root) {
  const fromRoot = relative(root, path);
  return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
}

async function gitValue(exec, args) {
  const { stdout } = await exec('git', args, { encoding: 'utf8' });
  return stdout.trim();
}

async function validateCheckout(exec, repo, file, index) {
  const key = `repositories[${index}]`;
  try {
    await gitValue(exec, ['check-ref-format', `refs/heads/${repo.integrationBranch}`]);
  } catch {
    throw new Error(`${key}.integrationBranch: invalid Git branch name`);
  }
  try {
    repo.checkout = await canonicalPath(resolve(repo.checkout));
    const args = ['-C', repo.checkout];
    const top = await gitValue(exec, [...args, 'rev-parse', '--show-toplevel']);
    if (await realpath(top) !== repo.checkout) throw new Error('expected the root of a Git working tree');
    const remote = await gitValue(exec, [...args, 'remote', 'get-url', 'origin']);
    const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d-]+\/[\w.-]+?)(?:\.git)?\/?$/iu;
    const origin = remote.match(match)?.[1];
    if (origin?.toLowerCase() !== repo.slug.toLowerCase()) {
      throw new Error(`expected origin ${repo.slug}, found ${origin ?? 'an unrecognized remote'}`);
    }
    return { ...repo, status: 'ready' };
  } catch (error) {
    return { ...repo, status: 'blocked(checkout)', reason: `${file}: ${key}.checkout (${repo.checkout}): ${error.message}` };
  }
}

export function isScheduleLabel(value) {
  return typeof value === 'string' && value.length <= 100 && /^[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)*$/.test(value) && !value.toLowerCase().startsWith('com.apple.');
}

function scheduling(config) {
  const values = record(config.schedule ?? {},'schedule');
  const label = string(values.label ?? 'dev.sutura.deps-triage','schedule.label');
  requireField(isScheduleLabel(label),'schedule.label','expected a user LaunchAgent label');
  const hour = number(values.hour ?? 9,'schedule.hour',{min:0,integer:true});
  const minute = number(values.minute ?? 0,'schedule.minute',{min:0,integer:true});
  requireField(hour < 24,'schedule.hour','expected 0 to 23');
  requireField(minute < 60,'schedule.minute','expected 0 to 59');
  const raw = record(record(config.pilot ?? {},'pilot').thresholds ?? {},'pilot.thresholds');
  const thresholds = {};
  for (const [key,fallback] of Object.entries({maxSafetyEvents:0,minIntegratedShare:0.5,maxMeanUsd:10,totalUsd:150})) {
    thresholds[key] = number(raw[key] ?? fallback,'pilot.thresholds.' + key,{min:0});
  }
  requireField(thresholds.maxSafetyEvents === 0,'pilot.thresholds.maxSafetyEvents','expected zero');
  requireField(thresholds.minIntegratedShare <= 1,'pilot.thresholds.minIntegratedShare','expected a share from zero to one');
  return {schedule:{label,hour,minute},pilot:{thresholds}};
}

export async function loadConfig(path, { exec = execFileAsync } = {}) {
  try {
    const config = record(JSON.parse(await readFile(path, 'utf8')), 'config');
    requireField(config.schemaVersion === schema, 'schemaVersion', `expected ${schema}`);
    const repos = config.repositories;
    requireField(Array.isArray(repos) && repos.length >= 1 && repos.length <= 50, 'repositories', 'expected 1 to 50 repositories');
    const seen = new Set();
    const repositories = [];
    for (const [index, raw] of repos.entries()) {
      repositories.push(await validateCheckout(exec, normalizeRepo(raw, index, seen), path, index));
    }
    const root = string(config.worktreeRoot === undefined ? defaultRoot : config.worktreeRoot, 'worktreeRoot');
    requireField(isAbsolute(root) || root.startsWith('~/'), 'worktreeRoot', 'expected an absolute path or ~/');
    const expandedRoot = root.startsWith('~/') ? join(homedir(), root.slice(2)) : root;
    let worktreeRoot;
    try {
      worktreeRoot = await canonicalPath(resolve(expandedRoot));
      await checkWorktreeLocation(worktreeRoot);
    } catch (error) {
      throw new Error(`worktreeRoot: ${error.message}`);
    }
    for (const checkout of [await realpath(projectRoot), ...repositories.map(repo => repo.checkout)]) {
      requireField(!isWithin(worktreeRoot, checkout), 'worktreeRoot', `must be outside checkout ${checkout}`);
    }
    const rawBudgets = record(config.budgets === undefined ? {} : config.budgets, 'budgets');
    const budgets = {};
    for (const [key, fallback] of Object.entries({ routineUsd: 5, majorUsd: 15, dailyUsd: 30 })) {
      budgets[key] = number(rawBudgets[key] === undefined ? fallback : rawBudgets[key], `budgets.${key}`, { min: 0 });
    }
    return {
      schemaVersion: schema, worktreeRoot, repositories, budgets, ...scheduling(config),
      engine: normalizeEngine(config.engine === undefined ? {} : config.engine),
      minAgeDays: number(config.minAgeDays === undefined ? 3 : config.minAgeDays, 'minAgeDays', { min: 0, integer: true }),
      maxMajorsPerRun: number(config.maxMajorsPerRun === undefined ? 1 : config.maxMajorsPerRun, 'maxMajorsPerRun', { min: 0, integer: true })
    };
  } catch (error) {
    throw new Error(`${path}: ${error.message}`, { cause: error });
  }
}
