import { spawn as spawnProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, posix, resolve } from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { writePrivateAtomic } from './fleet-incident-queue.mjs';

const workerUser = '1000:1000';
const checkout = '/work/repo';
const fullId = /^[a-f\d]{64}$/u;
const imageId = /^sha256:[a-f\d]{64}$/u;
const contextName = /^[a-z\d][a-z\d_.-]*$/iu;
const maxBundle = 256 * 1024 * 1024;
const maxOutput = 16 * 1024 * 1024;
const ownerLabel = 'dev.sutura.deps-triage';
const workerMounts = ['/home/node', '/tmp', '/work'];
const inspectOwned = '{"Id":{{json .Id}},"Name":{{json .Name}},"Image":{{json .Image}},"Labels":{{json .Config.Labels}},"User":{{json .Config.User}},"WorkingDir":{{json .Config.WorkingDir}},"Mounts":{{json .Mounts}},"HostConfig":{{json .HostConfig}}}';
const inspectConsumer = '{"NetworkMode":{{json .HostConfig.NetworkMode}},"IpcMode":{{json .HostConfig.IpcMode}},"PidMode":{{json .HostConfig.PidMode}},"VolumesFrom":{{json (index .HostConfig "VolumesFrom")}}}';

function launchDocker(argv) {
  const env = {};
  for (const key of ['PATH', 'HOME', 'USER', 'TMPDIR', 'LANG']) if (process.env[key]) env[key] = process.env[key];
  return spawnProcess('docker', argv, { env, stdio: 'pipe' });
}

export function workerExecArgs({ id, context }, argv, { cwd = checkout } = {}) {
  if (!fullId.test(id)) throw new Error('Expected a full Docker container ID');
  if (!contextName.test(context)) throw new Error('Invalid Docker context');
  if (typeof cwd !== 'string' || posix.normalize(cwd) !== cwd || !(cwd === checkout || cwd.startsWith(checkout + '/'))) {
    throw new Error('Worker cwd must be inside /work/repo');
  }
  if (!Array.isArray(argv) || !argv.length || !argv[0] || argv.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
    throw new Error('Expected a worker command argv');
  }
  return ['--context', context, 'exec', '-i', '--user', workerUser, '--workdir', cwd, id, ...argv];
}

// The controller supplies the identity. MCP tool input supplies only the command argv.
export function spawnWorkerCommand(identity, argv, { cwd, launch = launchDocker } = {}) {
  return launch(workerExecArgs(identity, argv, { cwd }));
}

async function invoke(launch, argv, { input, sink, timeoutMs = 60_000, signal, limit = maxOutput } = {}) {
  const child = launch(argv);
  const stdout = [];
  const stderr = [];
  let stopReason;
  function stop(reason) {
    if (stopReason) return;
    stopReason = reason;
    child.kill('SIGKILL');
  }
  const exit = new Promise((accept, reject) => {
    child.once('error', reject);
    child.once('close', (code) => accept(code));
  });
  const abort = () => stop('timeout');
  const timer = setTimeout(abort, timeoutMs);
  signal?.addEventListener('abort', abort, { once: true });
  const bound = (cap) => {
    let count = 0;
    return new Transform({ transform(chunk, encoding, done) {
      count += chunk.length;
      if (count > cap) { stop('output limit'); done(new Error('Worker output limit exceeded')); }
      else done(null, chunk);
    } });
  };
  const collect = list => new Writable({ write(chunk, encoding, done) { list.push(chunk); done(); } });
  try {
    const streams = [
      pipeline(child.stdout, bound(limit), sink ?? collect(stdout)),
      pipeline(child.stderr, bound(maxOutput), collect(stderr)),
    ];
    if (input) streams.push(pipeline(input, child.stdin));
    else child.stdin.end();
    if (signal?.aborted) abort();
    const [code] = await Promise.all([exit, ...streams]);
    return { code, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), timedOut: stopReason === 'timeout' };
  } catch (error) {
    stop('failed');
    if (stopReason === 'timeout') return { code: null, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') || 'Worker timed out', timedOut: true };
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

async function control(launch, argv) {
  const result = await invoke(launch, argv);
  if (result.code !== 0 || result.timedOut) throw new Error(result.stderr.trim() || 'Docker command failed or timed out');
  return result.stdout.trim();
}

function receiptPath(runDir, role) {
  if (!/^(?:engine|verify(?:-[1-9]\d*)?)$/u.test(role)) throw new Error('Invalid engine or verifier worker role');
  return join(runDir, `worker-${role}.json`);
}

async function privateDir(runDir) {
  const info = await lstat(runDir);
  if (!info.isDirectory() || (info.mode & 0o077)) throw new Error('Worker requires a private run directory');
}

async function inspectDaemon(launch, context) {
  if (!contextName.test(context)) throw new Error('Invalid Docker context');
  const call = args => control(launch, ['--context', context, ...args]);
  const endpoint = await call(['context', 'inspect', context, '--format', '{{.Endpoints.docker.Host}}']);
  if (!endpoint.startsWith('unix:///')) throw new Error('Worker requires a local Docker daemon');
  const daemon = await call(['info', '--format', '{{.ID}}']);
  if (!daemon || daemon === '<no value>') throw new Error('Docker daemon identity unavailable');
  return { endpoint, daemon };
}

async function inspect(launch, receipt) {
  const { endpoint, daemon } = await inspectDaemon(launch, receipt.context);
  if (endpoint !== receipt.endpoint || daemon !== receipt.daemon) throw new Error('Worker Docker endpoint or daemon identity changed');
  const lookup = receipt.id || receipt.name;
  let obj;
  try {
    obj = JSON.parse(await control(launch, ['--context', receipt.context, 'inspect', '--type', 'container', '--format', inspectOwned, lookup]));
  } catch (error) {
    if (error.message.includes('No such object: ' + lookup) || error.message.includes('No such container: ' + lookup)) return null;
    throw error;
  }
  if (!fullId.test(obj.Id) || (receipt.id && obj.Id !== receipt.id) || obj.Name !== '/' + receipt.name ||
      obj.Image !== receipt.imageId || obj.WorkingDir !== '/work' || obj.User !== workerUser ||
      Object.entries(receipt.labels).some(([key, val]) => obj.Labels?.[key] !== val)) {
    throw new Error('Worker ownership or container identity changed');
  }
  const cfg = obj.HostConfig;
  if (cfg.Privileged !== false || cfg.ReadonlyRootfs !== true || cfg.NetworkMode !== 'none' || cfg.PidMode ||
      cfg.IpcMode !== 'private' || cfg.CapAdd?.length || !cfg.CapDrop?.includes('ALL') ||
      !cfg.SecurityOpt?.some(item => ['no-new-privileges','no-new-privileges=true','no-new-privileges:true'].includes(item)) ||
      cfg.Binds?.length || cfg.VolumesFrom?.length || cfg.Devices?.length ||
      Object.keys(cfg.Tmpfs ?? {}).sort().join(' ') !== workerMounts.join(' ') ||
      obj.Mounts.some(mount => mount.Type !== 'tmpfs' || !workerMounts.includes(mount.Destination))) {
    throw new Error('Worker container isolation or mounts differ from the allocation receipt');
  }
  return obj;
}

async function assertNoConsumers(launch, receipt, id) {
  const args = ['--context', receipt.context];
  const ids = (await control(launch, [...args, 'ps', '-aq', '--no-trunc'])).split(/\s+/u).filter(value => value && value !== id);
  const refs = new Set([id, id.slice(0, 12), receipt.name, '/' + receipt.name]);
  // Request namespace and volume references only. Other containers can hold credentials.
  for (let i = 0; i < ids.length; i += 32) {
    const result = await control(launch, [...args, 'inspect', '--type', 'container', '--format', inspectConsumer, ...ids.slice(i, i + 32)]);
    for (const line of result.split('\n')) {
      const cfg = JSON.parse(line);
      const namespaces = [cfg.NetworkMode, cfg.IpcMode, cfg.PidMode].filter(mode => mode?.startsWith('container:')).map(mode => mode.slice(10));
      const volumes = (cfg.VolumesFrom ?? []).map(ref => ref.split(':')[0]);
      if ([...namespaces, ...volumes].some(ref => refs.has(ref))) throw new Error('Another container is a consumer of this worker');
    }
  }
}

export async function closeRecordedWorker(runDir, role, { launch = launchDocker, expectedRunId, expectedRepository } = {}) {
  await privateDir(runDir);
  const path = receiptPath(runDir, role);
  const stat = await lstat(path);
  if (!stat.isFile() || (stat.mode & 0o077)) throw new Error('Invalid worker ownership receipt');
  const receipt = JSON.parse(await readFile(path, 'utf8'));
  if (!receipt.labels?.[ownerLabel + '.token'] || receipt.labels[ownerLabel + '.run'] !== receipt.runId ||
      receipt.labels[ownerLabel + '.role'] !== role || receipt.runDir !== runDir || receipt.role !== role ||
      (expectedRunId && receipt.runId !== expectedRunId) || (expectedRepository && receipt.repository !== expectedRepository) ||
      receipt.class !== 'disposable' || receipt.workdir !== checkout || !imageId.test(receipt.imageId) ||
      !['allocating', 'created', 'running', 'cleanup-failed', 'removed'].includes(receipt.state) ||
      !/^[a-z\d][a-z\d_.-]*$/iu.test(receipt.runId) || receipt.name !== `sutura-deps-${role}-${receipt.runId}` ||
      (receipt.id && !fullId.test(receipt.id))) throw new Error('Invalid worker ownership receipt');
  if (receipt.state === 'removed') return receipt;
  try {
    const actual = await inspect(launch, receipt);
    if (actual) {
      receipt.id = actual.Id;
      await assertNoConsumers(launch, receipt, actual.Id);
      await control(launch, ['--context', receipt.context, 'rm', '-f', actual.Id]);
      if (await inspect(launch, receipt)) throw new Error('Worker still present after removal');
    }
    receipt.state = 'removed';
    delete receipt.error;
  } catch (error) {
    receipt.state = 'cleanup-failed';
    receipt.error = error.message;
    throw error;
  } finally { await writePrivateAtomic(path, receipt); }
  return receipt;
}

function environment(repo) {
  const values = repo.env ?? {};
  for (const [key, value] of Object.entries(values)) {
    if (!/^[a-z_][\w]*$/iu.test(key) || typeof value !== 'string' || value.includes('\0') ||
        /^(?:GIT_|GH_|GITHUB_|DOCKER_|SSH_|CLAUDE_|ANTHROPIC_|LD_|DYLD_|NPM_CONFIG_|PNPM_CONFIG_|COREPACK_|PRISMA_(?:BINARIES_MIRROR|ENGINES_MIRROR|ENGINES_CHECKSUM_IGNORE_MISSING)$|PATH$|HOME$|NODE_OPTIONS$|BASH_ENV$|ENV$)/iu.test(key)) {
      throw new Error('Invalid synthetic worker environment key ' + key);
    }
  }
  return {
    ...values, HOME: '/home/node', USER: 'node', TMPDIR: '/tmp',
    PATH: '/usr/local/bin:/usr/bin:/bin' + (repo.install?.[0] === 'pnpm' ? ':/work/.pnpm-tools/bin' : ''),
    ...(repo.install?.[0] === 'pnpm' ? {pnpm_config_store_dir:'/work/.pnpm-store'} : {}),
    ...(repo.prismaEngineDownloads === true ? {PRISMA_ENGINES_MIRROR:'http://127.0.0.1:4873/prisma'} : {}),
    GIT_AUTHOR_NAME: 'Dependency triage', GIT_AUTHOR_EMAIL: 'deps@localhost', GIT_COMMITTER_NAME: 'Dependency triage', GIT_COMMITTER_EMAIL: 'deps@localhost',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false', GIT_SSH_COMMAND: '/bin/false', GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '/dev/null', GIT_CONFIG_KEY_1: 'credential.helper', GIT_CONFIG_VALUE_1: '',
    COREPACK_NPM_REGISTRY: 'http://127.0.0.1:4873/', pnpm_config_registry: 'http://127.0.0.1:4873/',
    npm_config_registry: 'http://127.0.0.1:4873/', npm_config_replace_registry_host: 'always', npm_config_audit: 'false',
  };
}

const seed = `set -eu
umask 077
for tool in git node npm python3; do command -v "$tool" >/dev/null; done
cat > /tmp/seed.bundle
git init -q --initial-branch="$1" /work/repo
cd /work/repo
git -c protocol.file.allow=always fetch -q --no-tags --no-recurse-submodules /tmp/seed.bundle "refs/heads/$1"
test "$(git rev-parse --verify FETCH_HEAD)" = "$2"
git reset -q --hard FETCH_HEAD
rm /tmp/seed.bundle`;

export async function preflightWorker(image, { launch = launchDocker } = {}) {
  if (!imageId.test(image) && !/^[\w./:-]+@sha256:[a-f\d]{64}$/u.test(image)) throw new Error('Worker image must be pinned by digest or image ID');
  const context = await control(launch, ['context', 'show']);
  const { daemon, endpoint } = await inspectDaemon(launch, context);
  const cmd = argv => control(launch, ['--context', context, ...argv]);
  const imageInfo = JSON.parse(await cmd(['image', 'inspect', '--format', '{"Id":{{json .Id}},"Volumes":{{json (index .Config "Volumes")}}}', image]));
  if (!imageId.test(imageInfo.Id) || Object.keys(imageInfo.Volumes ?? {}).length) throw new Error('Worker image missing or declares implicit volumes');
  return {context, daemon, endpoint, imageInfo};
}

export async function startWorker({ runId, runDir, repo, role = 'engine', branch, baseSha, seedBundle, image }, { launch = launchDocker } = {}) {
  if (!/^[a-z\d][a-z\d_.-]*$/iu.test(runId) || !/^deps\/[a-z\d][a-z\d_.-]*$/iu.test(branch) || !/^[a-f\d]{40}$/u.test(baseSha)) {
    throw new Error('Invalid worker run, branch, or commit identity');
  }
  if (typeof repo?.slug !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/u.test(repo.slug)) {
    throw new Error('Expected a GitHub owner/name repository slug');
  }
  await privateDir(runDir);
  const path = receiptPath(runDir, role);
  const env = environment(repo);
  const seedInfo = await lstat(seedBundle);
  if (!seedInfo.isFile() || seedInfo.size > maxBundle) throw new Error('Seed bundle must be a bounded regular file');
  const {context, daemon, endpoint, imageInfo} = await preflightWorker(image,{launch});
  const cmd = argv => control(launch, ['--context', context, ...argv]);
  const labels = { [ownerLabel + '.run']: runId, [ownerLabel + '.role']: role, [ownerLabel + '.token']: randomUUID() };
  const receipt = { runId, runDir, role, repository: repo.slug, name: `sutura-deps-${role}-${runId}`, context, endpoint, daemon, labels, imageId: imageInfo.Id,
    class: 'disposable', workdir: checkout, teardown: 'Remove the verified owned container after the run', state: 'allocating' };
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(receipt)); await file.sync(); } finally { await file.close(); }
  const directory = await open(runDir, 'r');
  try { await directory.sync(); } finally { await directory.close(); }
  let closePending;
  let closed = false;
  let failure;
  function close() {
    closed = true;
    if (!closePending) closePending = closeRecordedWorker(runDir, role, { launch }).finally(() => { closePending = null; });
    return closePending;
  }
  try {
    const create = ['create', '--pull=never', '--name', receipt.name, '--network=none', '--ipc=private', '--read-only', '--init',
      '--user=1000:1000', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=512', '--memory=4g', '--cpus=2',
      '--log-driver=none', '--workdir', '/work', '--tmpfs', '/work:rw,exec,nosuid,nodev,size=3g,uid=1000,gid=1000,mode=0700',
      '--tmpfs', '/home/node:rw,nosuid,nodev,size=512m,uid=1000,gid=1000,mode=0700', '--tmpfs', '/tmp:rw,exec,nosuid,nodev,size=256m,mode=1777'];
    for (const [key, value] of Object.entries(labels)) create.push('--label', key + '=' + value);
    for (const [key, value] of Object.entries(env)) create.push('--env', key + '=' + value);
    const id = await cmd([...create, '--entrypoint', '/bin/sleep', imageInfo.Id, 'infinity']);
    if (!fullId.test(id)) throw new Error('Docker did not return a full container ID');
    receipt.id = id;
    receipt.state = 'created';
    await writePrivateAtomic(path, receipt);
    if (!await inspect(launch, receipt)) throw new Error('Allocated worker is missing');
    await cmd(['start', id]);
    const seeded = await invoke(launch, ['--context', context, 'exec', '-i', '--user', workerUser, '--workdir', '/work', id,
      '/bin/sh', '-c', seed, 'seed', branch, baseSha], { input: createReadStream(seedBundle), timeoutMs: 180_000 });
    if (seeded.code !== 0 || seeded.timedOut) throw new Error('Worker seed failed: ' + seeded.stderr);
    // Local checks identify the project via origin. Only the bundle supplies objects.
    await control(launch, workerExecArgs(receipt, ['/bin/sh', '-ec',
      'git remote add origin "$1" && git remote set-url --push origin no_push://disabled',
      'configure-origin', 'https://github.com/' + repo.slug + '.git']));
    receipt.state = 'running';
    await writePrivateAtomic(path, receipt);

    function ensureOpen() { if (closed) throw new Error('Worker is closed'); }
    async function execute(argv, options = {}) {
      ensureOpen();
      const command = workerExecArgs(receipt, argv, options);
      let result;
      try {
        result = await invoke(launch, command, { timeoutMs: options.timeoutMs, signal: options.signal });
        // Docker returns a nonzero exit for both workload failures and lost containers.
        if (result.code !== 0 && !result.timedOut) {
          const health = await invoke(launch,workerExecArgs(receipt,['/bin/true']),{timeoutMs:5000});
          if (health.code !== 0 || health.timedOut) throw Error('Worker unavailable: ' + (health.stderr || result.stderr));
        }
      } catch (error) { failure = error.message; await close(); throw error; }
      // Killing the local docker CLI alone would leave the workload running.
      if (result.timedOut) {
        failure = 'Worker command timed out';
        await close();
      }
      return result;
    }
    function spawn(argv) { ensureOpen(); return spawnWorkerCommand(receipt, argv, { launch }); }
    async function exportBundle(hostPath) {
      ensureOpen();
      if (dirname(resolve(hostPath)) !== resolve(runDir)) throw new Error('Candidate bundle destination must be in the run directory');
      if (!await inspect(launch, receipt)) throw new Error('Worker is missing');
      const output = await open(hostPath, 'wx', 0o600);
      try {
        const sink = output.createWriteStream();
        const code = await invoke(launch, workerExecArgs(receipt, ['/usr/bin/git', 'bundle', 'create', '-', 'refs/heads/' + branch]),
          { sink, limit: maxBundle, timeoutMs: 180_000 });
        if (code.code !== 0 || code.timedOut) throw new Error('Candidate bundle export failed: ' + code.stderr);
      } catch (error) {
        await rm(hostPath, { force: true });
        await close();
        throw error;
      } finally { await output.close(); }
    }
    return { id, context, execute, spawn, exportBundle, close, get failure() { return failure; } };
  } catch (error) {
    try { await close(); }
    catch (cleanup) { throw new Error(`${error.message}; worker cleanup failed: ${cleanup.message}`, { cause: error }); }
    throw error;
  }
}
