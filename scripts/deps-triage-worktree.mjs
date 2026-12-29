import { execFile } from 'node:child_process';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, rmdir } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const objectId = /^[a-f0-9]{40}$/u;
const gitControls = [
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false',
  '-c', 'core.protectHFS=true', '-c', 'core.protectNTFS=true', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false',
];

function requireSha(sha) {
  if (typeof sha !== 'string' || !objectId.test(sha)) throw new Error('Expected a full Git commit SHA');
}

function requireBranch(branch) {
  if (!/^deps\/[a-z\d][a-z\d._-]*$/iu.test(branch)) throw new Error('Expected a local deps/ candidate branch');
}

// The controller alone invokes Git on host checkouts. Never open a repository
// directory received from the worker or use the worker's .git/config.
export async function safeGit(checkout, { network = false } = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' });
  if (!network) Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' });
  const options = { env, timeout: 180_000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' };
  const gitArgs = ['-C', checkout, ...gitControls];
  // Attributes in a candidate can select any named host filter. Disable all
  // configured filter programs, including those installed in repo-local config.
  const { stdout } = await exec('git', [...gitArgs, 'config', '--null', '--name-only', '--list'], options);
  for (const key of stdout.split('\0')) {
    if (/^filter\..*\.(?:smudge|clean|process|required)$/su.test(key)) {
      gitArgs.push('-c', key + (key.endsWith('.required') ? '=false' : '='));
    }
  }
  return async (...args) => (await exec('git', [...gitArgs, ...args], options)).stdout.trimEnd();
}

export async function fetchBase(repo) {
  const git = await safeGit(repo.checkout, { network: true });
  const branch = 'refs/heads/' + repo.integrationBranch;
  await git('check-ref-format', branch);
  const target = 'refs/remotes/origin/' + repo.integrationBranch;
  await git('fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'origin', '+' + branch + ':' + target);
  const sha = await git('rev-parse', '--verify', target + '^{commit}');
  requireSha(sha);
  return sha;
}

async function identity(path) {
  const info = await lstat(path, { bigint: true });
  if (!info.isDirectory()) throw new Error('Expected a directory at ' + path);
  return info.dev + ':' + info.ino;
}

export async function createRunWorktree({ repo, worktreeRoot, runId, branch, baseSha }) {
  requireSha(baseSha);
  requireBranch(branch);
  if (!/^[a-z\d][a-z\d._-]*$/iu.test(runId)) throw new Error('Invalid run ID for a worktree');
  const checkout = await realpath(repo.checkout);
  const git = await safeGit(checkout);
  await git('check-ref-format', 'refs/heads/' + branch);
  if (!isAbsolute(worktreeRoot)) throw new Error('Expected an absolute worktree root');
  await mkdir(worktreeRoot, { recursive: true, mode: 0o700 });
  const root = await realpath(worktreeRoot);
  const fromCheckout = relative(checkout, root);
  if (root !== resolve(worktreeRoot) || !(fromCheckout === '..' || fromCheckout.startsWith('..' + sep))) {
    throw new Error('Worktree root must be a canonical path outside the primary checkout');
  }
  const path = join(root, runId);
  // mkdir without recursive mode claims only a previously absent path.
  await mkdir(path, { mode: 0o700 });
  try {
    await git('worktree', 'add', '--no-track', '-b', branch, path, baseSha);
  } catch (error) {
    // An interrupted Git operation can leave a worktree behind. Remove only
    // the still-empty owned directory; never force through partial creation.
    try {
      await rmdir(path);
    } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') throw new AggregateError([error, cleanup], 'Worktree creation failed; inspect retained path ' + path);
    }
    throw error;
  }
  const linked = await safeGit(path);
  const gitDir = await realpath(await linked('rev-parse', '--absolute-git-dir'));
  return { checkout, path, branch, baseSha, integrationBranch: repo.integrationBranch, gitDir,
    pathIdentity: await identity(path), gitDirIdentity: await identity(gitDir) };
}

async function ownedGit(receipt) {
  if (!receipt || !receipt.pathIdentity || !receipt.gitDirIdentity) throw new Error('Missing worktree creation receipt');
  requireBranch(receipt.branch);
  requireSha(receipt.baseSha);
  if (await identity(receipt.path) !== receipt.pathIdentity || await identity(receipt.gitDir) !== receipt.gitDirIdentity) {
    throw new Error('Worktree or Git metadata identity changed');
  }
  const dotGit = join(receipt.path, '.git');
  if (!(await lstat(dotGit)).isFile() || (await readFile(dotGit, 'utf8')).trimEnd() !== 'gitdir: ' + receipt.gitDir ||
      (await readFile(join(receipt.gitDir, 'gitdir'), 'utf8')).trimEnd() !== dotGit) {
    throw new Error('Worktree registration no longer matches its creation record');
  }
  const git = await safeGit(receipt.path);
  const primary = await safeGit(receipt.checkout);
  const common = await git('rev-parse', '--path-format=absolute', '--git-common-dir');
  if (common !== await primary('rev-parse', '--path-format=absolute', '--git-common-dir') ||
      await git('symbolic-ref', 'HEAD') !== 'refs/heads/' + receipt.branch) {
    throw new Error('Worktree repository or checked-out branch changed');
  }
  return git;
}

async function requireClean(git) {
  const state = await git('status', '--porcelain=v1', '-z', '--ignored', '--untracked-files=all', '--ignore-submodules=none');
  if (state) throw new Error('Worktree contains uncommitted, untracked or ignored files');
}

export async function writeSeedBundle(receipt, bundlePath) {
  const git = await ownedGit(receipt);
  if (await git('rev-parse', 'HEAD') !== receipt.baseSha) throw new Error('Candidate branch moved before seeding');
  const scratch = await mkdtemp(join(dirname(bundlePath), '.seed-'));
  const output = join(scratch, 'seed.bundle');
  try {
    await git('bundle', 'create', output, 'refs/heads/' + receipt.branch);
    if (await git('bundle', 'list-heads', output) !== receipt.baseSha + ' refs/heads/' + receipt.branch) {
      throw new Error('Candidate branch moved while creating the seed');
    }
    await chmod(output, 0o600);
    // link is atomic and refuses to replace an existing bundle or symlink.
    await link(output, bundlePath);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function importCandidateBundle(receipt, bundlePath, expectedSha) {
  requireSha(expectedSha);
  const git = await ownedGit(receipt);
  const bundle = resolve(bundlePath);
  if (!(await lstat(bundle)).isFile()) throw new Error('Expected a regular candidate bundle');
  const expectedRef = 'refs/heads/' + receipt.branch;
  if (await git('bundle', 'list-heads', bundle) !== expectedSha + ' ' + expectedRef) {
    throw new Error('Candidate bundle does not advertise exactly the expected SHA and branch');
  }
  await git('bundle', 'verify', bundle);
  await requireClean(git);
  if (await git('rev-parse', 'HEAD') !== receipt.baseSha) throw new Error('Candidate branch moved since creation');
  // Fetch inert objects only. Never fetch extra refs/tags or execute candidate
  // source. The controller's verified SHA and branch select the materialization.
  await git('-c', 'fetch.fsckObjects=true', '-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always',
    'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--refmap=', bundle, expectedRef);
  if (await git('cat-file', '-t', expectedSha) !== 'commit') throw new Error('Candidate SHA is not a commit');
  await git('merge-base', '--is-ancestor', receipt.baseSha, expectedSha);
  // Update files without forcing over local edits, then move the branch only
  // if it still points at the recorded base. On interruption the dirty tree is
  // retained for inspection and the primary checkout is unaffected.
  await git('read-tree', '-u', '-m', receipt.baseSha, expectedSha);
  await git('update-ref', expectedRef, expectedSha, receipt.baseSha);
  await requireClean(git);
  return expectedSha;
}

export async function finishRunWorktree(receipt, { candidateSha, expectedTip, allowUnintegrated = false } = {}) {
  let primary;
  let tip;
  try {
    const git = await ownedGit(receipt);
    await requireClean(git);
    tip = await git('rev-parse', 'HEAD');
    if (expectedTip && tip !== expectedTip) throw new Error('Owner changed the recorded branch tip');
    if (tip !== receipt.baseSha && !(allowUnintegrated && tip === candidateSha)) {
      try {
        const integration = await fetchBase(receipt);
        await git('merge-base', '--is-ancestor', tip, integration);
      } catch (error) {
        throw new Error('Could not prove integration of branch tip ' + tip + ': ' + error.message);
      }
    }
    primary = await safeGit(receipt.checkout);
  } catch (error) {
    return { status: 'retained', reason: error.message };
  }
  try {
    await primary('worktree', 'remove', '--', receipt.path);
    const ref = 'refs/heads/' + receipt.branch;
    const registrations = (await primary('worktree', 'list', '--porcelain', '-z')).split('\0');
    if (registrations.includes('branch ' + ref)) throw new Error('Branch now belongs to another worktree');
    await primary('update-ref', '-d', ref, tip);
    return { status: 'removed', reason: 'Removed owned worktree and branch at ' + tip };
  } catch (error) {
    return { status: 'cleanup-failed', reason: error.message };
  }
}
