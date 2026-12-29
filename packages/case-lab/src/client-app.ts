/// <reference lib="dom" />
/**
 * Case Lab browser behaviour: live dispatch on the index page, live result
 * lookup on the result page, and the consent banner on every page that carries
 * a consent-gated tracker. Everything it renders goes through the escaping
 * renderer; it never inserts unescaped input.
 *
 * `client.ts` is the bundle entry and runs `main` on load. This module runs
 * nothing on import, so a test can build a document first and then call one
 * function against it.
 */
import { caseLabCase, isCaseLabCaseId } from './cases.js';
import {
  CONSENT_STORAGE_KEY,
  PRIVACY_PATH,
  PRIVACY_TITLE,
  LIVE_REQUEST_ID,
  renderPendingBody,
  type ConsentTool,
} from './render.js';

import { newRequestId, resultAddress } from './labels.js';
import { readJson } from './read-json.js';
import { sendStart } from './start.js';
import { watchLiveResult } from './watch.js';

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    clarity?: (...args: unknown[]) => void;
  }
}

let cancelWatch: (() => void) | undefined;

const HEALTH = {
  checking: 'Checking connection…',
  enabled: 'Live runs are enabled. Each start dispatches one real Sutura run in the public demo repository.',
  unavailable: 'Live runs are unavailable right now. Every case has a recorded result you can open.',
  disabled: 'Live runs are disabled right now. Every case has a recorded result you can open.',
};
const CHECK_FIRST = 'Check this address before starting again.';

function replaceFragment(query: string): boolean {
  try {
    const url = new URL(window.location.href);
    url.hash = query.slice(1);
    window.history.replaceState(window.history.state, '', url.href);
    return window.location.hash === url.hash;
  } catch {
    return false;
  }
}

function showAddress(address: string): HTMLAnchorElement {
  const link = document.createElement('a');
  link.id = 'live-result';
  link.href = siteRoot() + address;
  link.textContent = link.href;
  const code = document.createElement('code');
  code.append(link);
  const panel = document.createElement('p');
  panel.append('Open or copy your result address ', code);
  document.getElementById('live-status')!.after(panel);
  return link;
}

function restoreAddress() {
  const query = new URLSearchParams(window.location.hash.slice(1));
  const id = query.get('id') ?? '';
  const item = query.get('case');
  if (!LIVE_REQUEST_ID.test(id) || !isCaseLabCaseId(item) || query.get('v') !== '2') return;
  const run = Number(query.get('run'));
  const link = showAddress(resultAddress(id, item, Number.isSafeInteger(run) && run > 0 ? run : undefined));
  return { link, notice: `${caseLabCase(item).title}. ${CHECK_FIRST}` };
}

const pages = new WeakMap<Document, ReturnType<typeof bindLiveButtons>>();

function bindLiveButtons(apiBase: string) {
  const status = document.getElementById('live-status')!;
  const buttons = document.querySelectorAll<HTMLButtonElement>('button.button-live');
  const retry = actionButton('Check connection', () => void check(true));
  retry.id = 'check-connection';
  const catalog = document.createElement('a');
  catalog.href = '#cases';
  catalog.textContent = 'Open recorded cases';
  catalog.addEventListener('click', event => {
    // Keep a saved request in the URL fragment when jumping to the case list.
    event.preventDefault();
    document.querySelector<HTMLAnchorElement>('#cases .case-card a')?.focus();
  });
  const actions = document.createElement('p');
  actions.className = 'actions';
  actions.append(retry, catalog);
  let reading: AbortController | undefined;
  let connection: keyof typeof HEALTH = 'checking';
  let locked = false;
  let notice = '';
  let dismiss: HTMLButtonElement | undefined;

  // Neither a health response nor a cooldown timer can clear the other hold.
  function render() {
    const ready = connection === 'enabled' && !reading;
    for (const button of buttons) button.disabled = !ready || locked;
    if (dismiss) dismiss.disabled = !ready;
    retry.disabled = !!reading;
    if (connection === 'unavailable' && !actions.isConnected) status.after(actions);
    if (connection !== 'unavailable') actions.remove();
    const health = reading ? HEALTH.checking : HEALTH[connection];
    if (!ready) status.textContent = [notice, health].filter(Boolean).join(' ');
    else if (notice && !locked) status.textContent = `${notice} You can try again now.`;
    else status.textContent = notice || health;
  }

  function update(text: string, hold = true) {
    notice = text;
    locked = hold;
    render();
  }

  function offerAnotherStart(link: HTMLAnchorElement, text: string) {
    dismiss = actionButton('Choose a different run', () => {
      if (!replaceFragment('')) return update('Cannot clear this address from browser history. Starts remain disabled.');
      link.closest('p')!.remove();
      dismiss = undefined;
      update('', false);
      buttons[0]?.focus();
    });
    dismiss.id = 'dismiss-start';
    link.closest('p')!.append(document.createElement('br'), dismiss);
    update(text);
  }

  function offline() {
    reading?.abort();
    reading = undefined;
    connection = 'unavailable';
    render();
  }

  async function check(manual = false) {
    if (!manual && !window.navigator.onLine) return offline();
    if (reading) return;
    const request = new AbortController();
    reading = request;
    const timeout = setTimeout(() => request.abort(), 10_000);
    render();
    let enabled: unknown;
    try {
      const response = await fetch(`${apiBase}/api/health`, { cache: 'no-store', redirect: 'error', signal: request.signal });
      if (response.status === 200) enabled = (await readJson(response, 16_384) as { enabled?: unknown } | null)?.enabled;
      else void response.body?.cancel().catch(() => undefined);
    } catch {
      // Transport failures and invalid replies both require fresh confirmation.
    } finally {
      clearTimeout(timeout);
    }
    if (reading !== request) return;
    reading = undefined;
    if (request.signal.aborted || !window.navigator.onLine) return offline();
    connection = enabled === true ? 'enabled' : enabled === false ? 'disabled' : 'unavailable';
    render();
  }

  const saved = restoreAddress();
  if (saved) offerAnotherStart(saved.link, saved.notice);
  for (const button of buttons) {
    button.onclick = () => void startLiveRun(apiBase, button.dataset.caseId ?? '', button);
  }
  window.addEventListener('offline', offline);
  window.addEventListener('online', () => void check());
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    reading?.abort();
    reading = undefined;
    void check();
  });
  return { apiBase, check, offline, update, offerAnotherStart };
}

export async function enableLiveButtons(apiBase: string | undefined): Promise<void> {
  if (apiBase === undefined) {
    const saved = restoreAddress();
    const text = 'Live runs are not configured for this build. Every case has a recorded result you can open.';
    document.getElementById('live-status')!.textContent = saved ? `${saved.notice} ${text}` : text;
    return;
  }
  const page = pages.get(document) ?? bindLiveButtons(apiBase);
  pages.set(document, page);
  await page.check();
}

export async function startLiveRun(apiBase: string, caseId: string, button: HTMLButtonElement): Promise<void> {
  const page = pages.get(document);
  if (!page || page.apiBase !== apiBase || button.disabled || !isCaseLabCaseId(caseId)) return;
  if (!window.navigator.onLine) return page.offline();
  page.update(`Starting ${caseLabCase(caseId).title}…`);
  let id: string;
  try {
    id = newRequestId();
  } catch {
    page.update('This browser could not create a request ID. No request was sent.');
    return;
  }
  const link = showAddress(resultAddress(id, caseId));
  link.focus();
  if (!replaceFragment(link.search)) {
    page.update('Could not save this address in browser history. No request was sent. Starts are disabled.');
    return;
  }
  // Returning from the back-forward cache must never redirect on a late reply.
  let left = false;
  const unconfirmed = () => page.offerAnotherStart(link, `Start unconfirmed. ${CHECK_FIRST}`);
  const leave = () => {
    left = true;
    unconfirmed();
  };
  window.addEventListener('pagehide', leave, { once: true });
  const reply = await sendStart(apiBase, caseId, id);
  window.removeEventListener('pagehide', leave);
  if (left) return;
  if (reply.state === 'unknown') return unconfirmed();
  if (reply.state === 'accepted') {
    if (reply.workflowRunId !== undefined) {
      link.href = siteRoot() + resultAddress(id, caseId, reply.workflowRunId);
      link.textContent = link.href;
      replaceFragment(link.search);
    }
    page.offerAnotherStart(link, `Start accepted. ${CHECK_FIRST}`);
    window.location.assign(link.href);
    return;
  }
  link.closest('p')!.remove();
  const wait = reply.retryAfterSeconds ?? 0;
  const retry = wait > 0 ? ` Try again in about ${Math.ceil(wait / 60)} minutes.` : '';
  const reason = `Live run refused: ${reply.error}.`;
  if (!replaceFragment('')) {
    page.update(`${reason} Cannot clear the address from browser history. Starts remain disabled.`);
    return;
  }
  page.update(`${reason}${retry} The recorded result stays available.`, wait > 0);
  if (wait) setTimeout(() => page.update(reason, false), wait * 1000);
}

function siteRoot(): string {
  return document.querySelector('main')?.dataset.siteRoot ?? '/';
}

type ConsentChoice = 'granted' | 'denied';

const TOOL_NAMES: Readonly<Record<ConsentTool, string>> = Object.freeze({ ga4: 'Google Analytics', clarity: 'Microsoft Clarity' });

function storedConsent(): ConsentChoice | undefined {
  try {
    const value = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    return value === 'granted' || value === 'denied' ? value : undefined;
  } catch {
    return undefined;
  }
}

function storeConsent(choice: ConsentChoice): void {
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, choice);
  } catch {
    // Storage can be unavailable; the choice then lasts for this page only.
  }
}

/** Upgrade the consent defaults declared in the head. Only analytics storage is ever granted. */
function grantConsent(tools: readonly ConsentTool[]): void {
  if (tools.includes('ga4')) window.gtag?.('consent', 'update', { analytics_storage: 'granted' });
  if (tools.includes('clarity')) window.clarity?.('consent');
}

function actionButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button';
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function renderConsentBanner(tools: readonly ConsentTool[]): void {
  const banner = document.createElement('aside');
  banner.className = 'consent';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Cookie consent');
  const text = document.createElement('p');
  text.textContent = `Allow ${tools.map((tool) => TOOL_NAMES[tool]).join(' and ')} to use analytics cookies? Your browser can save public pages for offline reading either way.`;
  const actions = document.createElement('p');
  actions.className = 'actions';
  const close = (choice: ConsentChoice): void => {
    storeConsent(choice);
    if (choice === 'granted') grantConsent(tools);
    banner.remove();
  };
  const privacy = document.createElement('a');
  privacy.href = `${siteRoot()}${PRIVACY_PATH}`;
  privacy.textContent = PRIVACY_TITLE;
  actions.append(actionButton('Accept', () => close('granted')), actionButton('Decline', () => close('denied')), privacy);
  banner.append(text, actions);
  document.body.append(banner);
}

/** Runs on every page that carries a consent-gated tracker; no-op elsewhere. */
export function setupConsent(root: HTMLElement): void {
  const tools = (root.dataset.consent ?? '').split(',').filter((tool): tool is ConsentTool => tool === 'ga4' || tool === 'clarity');
  if (tools.length === 0) return;
  const stored = storedConsent();
  if (stored === 'granted') {
    grantConsent(tools);
    return;
  }
  if (stored === undefined) renderConsentBanner(tools);
}

export function main(): void {
  cancelWatch?.();
  const root = document.querySelector('main');
  if (!root) return;
  setupConsent(root);
  const page = root.dataset.page;
  const apiBase = root.dataset.apiBase;
  if (page === 'index') {
    void enableLiveButtons(apiBase);
    return;
  }
  if (page === 'result') {
    const requestId = new URLSearchParams(window.location.search).get('id') ?? '';
    if (!LIVE_REQUEST_ID.test(requestId)) {
      root.innerHTML = renderPendingBody({ requestId: 'unknown', caseTitle: undefined, status: 'Unknown result id. A live result address looks like /result/?id=cl-<digits>-<hex>.' });
      return;
    }
    cancelWatch = watchLiveResult(requestId, root, siteRoot());
  }
}
