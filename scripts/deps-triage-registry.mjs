const origin = 'https://registry.npmjs.org';
const prismaOrigin = 'https://binaries.prisma.sh';
const activeLimit = 8;
const queueLimit = 128;
const maxFrame = 2048;
const maxRequests = 24_000;
const maxTotalBytes = 2 * 1024 ** 3;
const maxTarballBytes = 128 * 1024 ** 2;
// Full documents for these packages exceed 16 MiB and include publish dates pnpm requires.
const largeMetadataPackages = new Set([
  'playwright', 'playwright-core', '@typescript-eslint/typescript-estree', '@typescript-eslint/eslint-plugin'
]);

// Only this function's source goes into the worker. Its stdin and stdout are the private transport.
function registryWorker() {
  const { createServer } = require('node:http');
  const { createInterface } = require('node:readline');
  const send = frame => process.stdout.write(JSON.stringify(frame) + '\n');
  const waiting = new Map();
  let next = 0;
  const server = createServer({ headersTimeout: 15_000, requestTimeout: 90_000, maxHeaderSize: 8192 }, (req, res) => {
    const prismaCredentials = req.url.startsWith('/prisma/') &&
      ['authorization','proxy-authorization','cookie'].some(key => req.headers[key] !== undefined);
    if (prismaCredentials || !['GET', 'HEAD'].includes(req.method) || req.url.length > 1024 || req.headers['transfer-encoding'] || Number(req.headers['content-length'] || 0) !== 0) {
      res.writeHead(400).end();
      return;
    }
    if (waiting.size >= 128) {
      res.writeHead(429).end();
      return;
    }
    const id = ++next;
    waiting.set(id, res);
    res.on('close', () => {
      if (waiting.delete(id)) send({ cancel: id });
    });
    const fullMetadata = /^application\/json(?:[;,]|$)/iu.test(req.headers.accept ?? '');
    send({ id, method: req.method, path: req.url, fullMetadata, pnpm: /^pnpm\//i.test(req.headers['user-agent'] || '') });
  });
  server.maxConnections = 160;
  server.on('clientError', (_error, socket) => socket.destroy());
  server.listen(Number(process.argv[1]), '127.0.0.1', () => send({ ready: server.address().port }));
  process.stdout.on('error', () => process.exit(1));
  process.stdin.on('end', () => process.exit(0));

  (async () => {
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      const frame = JSON.parse(line);
      const res = waiting.get(frame.id);
      if (!res || res.destroyed) continue;
      if (frame.status) res.writeHead(frame.status, { 'content-type': frame.type || 'application/json' });
      if (frame.chunk) {
        const chunk = Buffer.from(frame.chunk, 'base64');
        await new Promise(resolve => {
          res.once('close', resolve);
          res.write(chunk, () => { res.off('close', resolve); resolve(); });
        });
      }
      if (frame.end) {
        waiting.delete(frame.id);
        res.end();
      } else if (frame.abort) {
        waiting.delete(frame.id);
        res.destroy();
      }
    }
  })().catch(() => process.exit(1));
}

function target(path) {
  if (typeof path !== 'string' || path.length > 1024 || !path.startsWith('/') || /[?#\\\x00-\x20]/.test(path)) return;
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return; }
  const parts = /^\/((?:@[a-z\d][a-z\d._-]*\/)?[a-z\d][a-z\d._-]*)(?:\/-\/([a-z\d][a-z\d._+-]*\.tgz))?$/i.exec(decoded);
  if (!parts || parts[1].length > 214) return;
  const [, name, tarball] = parts;
  if (tarball) {
    const prefix = name.split('/').at(-1) + '-';
    if (!tarball.startsWith(prefix) || !/^\d[\w.+-]*\.tgz$/.test(tarball.slice(prefix.length))) return;
  }
  // npm's metadata uses the encoded scoped separator; tarballs use literal path segments.
  const pathAtRegistry = tarball ? '/' + name + '/-/' + tarball : '/' + name.replaceAll('/', '%2f');
  return { name, tarball, pathAtRegistry };
}

function downloadTarget(path, prismaEngineDownloads, maxMetadataBytes, fullMetadata) {
  // Prisma 7 for the bookworm ARM64 worker fetches an archive and both compressed and uncompressed checksums.
  if (prismaEngineDownloads === true && typeof path === 'string') {
    const match = /^\/prisma(\/all_commits\/[a-f0-9]{40}\/linux-arm64-openssl-3\.0\.x\/schema-engine(?:\.gz(?:\.sha256)?|\.sha256))$/u.exec(path);
    if (match && match[0] === path) {
      const checksum = path.endsWith('.sha256');
      return {url:prismaOrigin + match[1],type:checksum ? 'text/plain' : 'application/octet-stream',
        limit:checksum ? 1024 : maxTarballBytes,headers:{accept:'*/*','accept-encoding':'identity'}};
    }
  }
  const pkg = target(path);
  if (!pkg) return;
  const largeMetadata = fullMetadata && largeMetadataPackages.has(pkg.name);
  const metadataLimit = maxMetadataBytes ?? (largeMetadata ? 32 : 16) * 1024 ** 2;
  const type = pkg.tarball ? 'application/octet-stream' : 'application/json';
  const accept = pkg.tarball || fullMetadata ? type : 'application/vnd.npm.install-v1+json';
  return {url:origin + pkg.pathAtRegistry,type,
    metadata:pkg.tarball ? undefined : pkg.name,limit:pkg.tarball ? maxTarballBytes : metadataLimit,
    headers:{accept}};
}

function localMetadata(bytes, pkg, localUrl, pnpm) {
  const data = JSON.parse(bytes.toString('utf8'));
  if (!data || data.name !== pkg || !data.versions || typeof data.versions !== 'object' || Array.isArray(data.versions)) throw Error('Invalid npm metadata');
  for (const version of Object.values(data.versions)) {
    if (typeof version?.dist?.tarball !== 'string') throw Error('Missing npm tarball');
    const remote = new URL(version.dist.tarball);
    const parsed = target(remote.pathname);
    if (remote.origin !== origin || remote.username || remote.password || remote.search || remote.hash || parsed?.name !== pkg || !parsed.tarball) {
      throw Error('Unverified npm tarball');
    }
    // npm translates the transport URL itself and records this value in package-lock.json.
    // pnpm fetches this field verbatim, but omits normal registry tarball URLs from its lock.
    if (pnpm) version.dist.tarball = localUrl + parsed.pathAtRegistry.slice(1);
  }
  return Buffer.from(JSON.stringify(data));
}

export async function openRegistryBridge(spawnWorker, { fetchImpl = fetch, port = 4873, maxMetadataBytes, prismaEngineDownloads = false } = {}) {
  const source = '(' + registryWorker.toString() + ')()';
  const child = await spawnWorker(['node', '--input-type=commonjs', '-e', source, String(port)]);
  const active = new Map();
  const queued = new Map();
  let frames = 0;
  let totalBytes = 0;
  let lastId = 0;
  let localUrl;
  let stopped = false;
  let onReady;
  let onStartupFailure;
  const ready = new Promise((resolve, reject) => { onReady = resolve; onStartupFailure = reject; });
  // An exec transport must be reaped even if startup or a frame fails.
  const exited = new Promise(resolve => { child.once('close', resolve); });
  async function close(reason = Error('Registry worker stopped')) {
    if (!stopped) {
      stopped = true;
      onStartupFailure(reason instanceof Error ? reason : Error('Registry worker stopped'));
      queued.clear();
      for (const controller of active.values()) controller.abort();
      child.stdin.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    const force = setTimeout(() => child.kill('SIGKILL'), 500);
    try { await exited; } finally { clearTimeout(force); }
  }
  child.stderr?.resume();
  child.on('error', error => { void close(error); });
  child.stdin.on('error', error => { void close(error); });
  child.once('close', () => { void close(); });

  function send(frame) {
    if (stopped) return Promise.reject(Error('Registry worker stopped'));
    return new Promise((resolve, reject) => child.stdin.write(JSON.stringify(frame) + '\n', error => error ? reject(error) : resolve()));
  }

  async function serve(frame, controller) {
    const { id, method, path } = frame;
    let headerSent = false;
    const timeout = setTimeout(() => controller.abort(), 90_000);
    const sendChunk = async bytes => {
      for (let offset = 0; offset < bytes.length; offset += 32 * 1024) {
        controller.signal.throwIfAborted();
        await send({ id, chunk: bytes.subarray(offset, offset + 32 * 1024).toString('base64') });
      }
    };
    try {
      const download = downloadTarget(path,prismaEngineDownloads,maxMetadataBytes,frame.pnpm === true && frame.fullMetadata === true);
      if (!download || !['GET', 'HEAD'].includes(method)) {
        await send({ id, status: 400, end: true });
        return;
      }
      const {url, type, limit, headers, metadata} = download;
      const response = await fetchImpl(url, {
        method, credentials: 'omit', redirect: 'error', signal: controller.signal, headers
      });
      if (!response.ok || method === 'HEAD') {
        const status = response.ok ? 200 : [404, 429].includes(response.status) ? response.status : 502;
        await send({ id, status, type, end: true });
        return;
      }
      if (!response.body || Number(response.headers.get('content-length')) > limit) throw Error('Invalid registry response size');
      let size = 0;
      const chunks = [];
      if (!metadata) {
        await send({ id, status: 200, type });
        headerSent = true;
      }
      for await (const part of response.body) {
        controller.signal.throwIfAborted();
        size += part.byteLength;
        totalBytes += part.byteLength;
        if (totalBytes > maxTotalBytes) { void close(Error('Registry byte budget exceeded')); return; }
        if (size > limit) throw Error('Registry response too large');
        const bytes = Buffer.from(part.buffer, part.byteOffset, part.byteLength);
        if (!metadata) await sendChunk(bytes);
        else chunks.push(bytes);
      }
      if (metadata) {
        const bytes = localMetadata(Buffer.concat(chunks, size), metadata, localUrl, frame.pnpm === true);
        await send({ id, status: 200, type });
        headerSent = true;
        await sendChunk(bytes);
      }
      await send({ id, end: true });
    } catch {
      if (!stopped) await send(headerSent ? { id, abort: true } : { id, status: 502, end: true });
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
  function pump() {
    while (!stopped && active.size < activeLimit && queued.size) {
      const [id, frame] = queued.entries().next().value;
      queued.delete(id);
      const controller = new AbortController();
      active.set(id, controller);
      serve(frame, controller).catch(error => close(error)).finally(() => { active.delete(id); pump(); });
    }
  }

  function receive(line) {
    if (++frames > maxRequests * 2 + 1) throw Error('Registry worker traffic limit exceeded');
    const frame = JSON.parse(line);
    if (!localUrl) {
      if (!Number.isInteger(frame?.ready) || frame.ready < 1 || frame.ready > 65535 || (port && frame.ready !== port)) throw Error('Invalid registry worker readiness frame');
      localUrl = 'http://127.0.0.1:' + frame.ready + '/';
      onReady();
      return;
    }
    if (Number.isSafeInteger(frame?.cancel)) {
      queued.delete(frame.cancel);
      active.get(frame.cancel)?.abort();
      return;
    }
    if (!Number.isSafeInteger(frame?.id) || frame.id <= lastId || frame.id > maxRequests || queued.size + active.size >= queueLimit) {
      throw Error('Invalid registry worker request or traffic limit');
    }
    lastId = frame.id;
    queued.set(frame.id, frame);
    pump();
  }
  async function readFrames() {
    let line = '';
    for await (const chunk of child.stdout) {
      for (const segment of chunk.toString('utf8').split(/(?<=\n)/)) {
        if (line.length + segment.length > maxFrame) throw Error('Registry worker frame exceeds protocol limit');
        line += segment;
        if (line.endsWith('\n')) { receive(line); line = ''; }
      }
    }
  }
  readFrames().catch(error => close(error));
  const startup = setTimeout(() => { void close(Error('Registry worker startup timed out')); }, 10_000);
  try { await ready; }
  catch (error) { await close(error); throw error; }
  finally { clearTimeout(startup); }
  close.url = localUrl;
  return close;
}
