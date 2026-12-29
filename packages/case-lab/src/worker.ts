/// <reference lib="webworker" />
/** Standalone worker. The site builder supplies the final routes and byte identities. */
export interface OfflineAsset {
  path: string;
  size: number;
  hash: string;
}

declare const self: ServiceWorkerGlobalScope;
declare const CASE_LAB_OFFLINE: { root: string; version: string; digest: string; assets: OfflineAsset[] };
const { root, version, digest, assets } = CASE_LAB_OFFLINE;
const prefix = `sutura-case-lab:${root}:`;
const cacheName = prefix + digest;
const site = self.location.origin + root;
const urls = new Set(assets.map(asset => self.location.origin + asset.path));
const savedHeader = 'X-Sutura-Saved-At';

function expectedType(path: string, type: string): boolean {
  if (path.endsWith('/')) return type === 'text/html';
  if (path.endsWith('.css')) return type === 'text/css';
  if (path.endsWith('.svg')) return type === 'image/svg+xml';
  return path.endsWith('.js') && (type === 'text/javascript' || type === 'application/javascript');
}

async function download({ path, size, hash }: OfflineAsset) {
  const request = new Request(self.location.origin + path, {
    mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'no-store',
  });
  const response = await fetch(request, { signal: AbortSignal.timeout(45_000) });
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (response.status !== 200 || response.url !== request.url || !expectedType(path, type) || !response.body) {
    throw new Error(`Invalid offline response for ${path}`);
  }
  // Bound decoded bytes as well as time. A compressed response's Content-Length is not its decoded size.
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (offset !== size || Array.from(sha, b => b.toString(16).padStart(2, '0')).join('') !== hash) {
    throw new Error(`Offline content changed for ${path}`);
  }
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return { request, bytes, headers };
}

async function savedAt(): Promise<string | undefined> {
  if (!await caches.has(cacheName)) return;
  const cache = await caches.open(cacheName);
  const keys = new Set((await cache.keys()).map(request => request.url));
  for (const url of urls) if (!keys.has(url)) return;
  return (await cache.match(site))?.headers.get(savedHeader) ?? undefined;
}

async function save(): Promise<string> {
  if (self.registration.scope !== site) throw new Error('Offline scope mismatch');
  // Verify the whole build before the first write. Serialize puts so a quota failure cannot race cleanup.
  const files = await Promise.all(assets.map(download));
  const cache = await caches.open(cacheName);
  const time = new Date().toISOString();
  try {
    for (const { request, bytes, headers } of files) {
      headers.set(savedHeader, time);
      await cache.put(request, new Response(bytes, { headers }));
    }
    if (await savedAt() !== time) throw new Error('Incomplete offline cache');
    return time;
  } catch (error) {
    await caches.delete(cacheName);
    throw error;
  }
}

let saving: Promise<string> | undefined;
async function availability(online: boolean) {
  const time = await savedAt();
  if (time || !online) return time;
  return saving ??= save().finally(() => { saving = undefined; });
}

self.addEventListener('install', event => event.waitUntil(availability(true)));

// Keep the normal waiting period so that open pages finish with the assets they started with.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(prefix) && name !== cacheName && /^[a-f0-9]{64}$/u.test(name.slice(prefix.length))) {
        await caches.delete(name);
      }
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  const port = event.ports[0];
  if (!port || event.data?.type !== 'case-lab-availability') return;
  event.waitUntil(availability(event.data.online === true).then(
    time => port.postMessage(time ? { version, time } : null),
    () => port.postMessage(null),
  ));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const shell = site + 'result/';
  // Only a live navigation maps a query to the generic page. Never store or rewrite its address.
  const key = request.mode === 'navigate' && request.url.startsWith(shell + '?') ? shell : request.url;
  if (!urls.has(key)) return;
  event.respondWith(caches.match(key, { cacheName }).catch(() => undefined).then(hit => hit ?? fetch(request)));
});
