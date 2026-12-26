/// <reference lib="dom" />
/** Small deferred entry for every page, including static builds without the live client. */
const unavailable = 'Pages could not be saved. Reconnect and reload.';

async function activeWorker(update: boolean): Promise<ServiceWorker> {
  if (!window.isSecureContext || !navigator.serviceWorker) throw new Error('Offline storage unavailable');
  const root = document.querySelector('main')!.dataset.siteRoot!;
  const scope = location.origin + root;
  const service = navigator.serviceWorker;
  let registration = await service.getRegistration(scope);
  if (registration?.scope !== scope) {
    registration = await service.register(scope + 'sw.js', { scope, updateViaCache: 'none' });
  } else if (update && navigator.onLine && registration.active && !registration.installing && !registration.waiting) {
    // A failed refresh does not invalidate the active release.
    void registration.update().catch(() => undefined);
  }
  const worker = registration.active ?? registration.waiting ?? registration.installing;
  if (!worker || worker.scriptURL !== scope + 'sw.js') throw new Error('No Case Lab worker');
  // service.ready never rejects, even if the first installation fails.
  return new Promise((resolve, reject) => {
    const check = () => {
      if (worker.state === 'activated') resolve(worker);
      else if (worker.state === 'redundant') reject(new Error('Offline installation failed'));
      else return;
      worker.removeEventListener('statechange', check);
    };
    worker.addEventListener('statechange', check);
    check();
  });
}

async function checkPages(update: boolean, display: (message: string) => void): Promise<void> {
  const channel = new MessageChannel();
  const timeout = setTimeout(() => finish(unavailable), 60_000);
  function finish(message: string) {
    clearTimeout(timeout);
    channel.port1.close();
    display(message);
  }
  try {
    const worker = await activeWorker(update);
    channel.port1.onmessage = ({ data }) => {
      finish(data ? `Saved for offline reading. Release ${data.version} · ${data.time}.` : unavailable);
    };
    worker.postMessage({ type: 'case-lab-availability', online: navigator.onLine }, [channel.port2]);
  } catch {
    finish(unavailable);
  }
}

window.addEventListener('load', () => {
  const status = document.getElementById('offline-status');
  if (!status) return;
  let latest = 0;
  const refresh = () => {
    const check = ++latest;
    // Probe for updates once per visit. A late reply cannot overwrite a newer connectivity check.
    void checkPages(check === 1, message => {
      if (check === latest) status.textContent = message;
    });
  };
  refresh();
  window.addEventListener('online', refresh);
  window.addEventListener('offline', refresh);
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
});
