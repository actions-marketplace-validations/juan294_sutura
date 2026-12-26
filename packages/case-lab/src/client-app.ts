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
import { sendStart } from './start.js';
import { watchLiveResult } from './watch.js';

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    clarity?: (...args: unknown[]) => void;
  }
}

let cancelWatch: (() => void) | undefined;

function setStatus(text: string): void {
  const status = document.getElementById('live-status');
  if (status) status.textContent = text;
}

async function fetchJson(url: string, init?: RequestInit): Promise<{ status: number; body: unknown }> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return { status: response.status, body };
}

const READY = 'Live runs are enabled. Each start dispatches one real Sutura run in the public demo repository.';
const CHECK_FIRST = 'Check this address before starting again.';

function lockStarts(locked: boolean): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('button.button-live')) button.disabled = locked;
}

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

function restoreAddress(): HTMLAnchorElement | undefined {
  const query = new URLSearchParams(window.location.hash.slice(1));
  const id = query.get('id') ?? '';
  const item = query.get('case');
  if (!LIVE_REQUEST_ID.test(id) || !isCaseLabCaseId(item) || query.get('v') !== '2') return;
  const run = Number(query.get('run'));
  setStatus(`${caseLabCase(item).title}. ${CHECK_FIRST}`);
  return showAddress(resultAddress(id, item, Number.isSafeInteger(run) && run > 0 ? run : undefined));
}

function offerAnotherStart(link: HTMLAnchorElement): void {
  const dismiss = actionButton('Choose a different run', () => {
    if (!replaceFragment('')) {
      setStatus('Cannot clear this address from browser history. Starts remain disabled.');
      return;
    }
    link.closest('p')!.remove();
    lockStarts(false);
    setStatus(READY);
    document.querySelector<HTMLButtonElement>('.button-live')?.focus();
  });
  dismiss.id = 'dismiss-start';
  link.closest('p')!.append(document.createElement('br'), dismiss);
}

export async function enableLiveButtons(apiBase: string | undefined): Promise<void> {
  const saved = restoreAddress();
  if (apiBase === undefined) {
    setStatus('Live runs are not configured for this build. Every case has a recorded result you can open.');
    return;
  }
  try {
    const health = await fetchJson(`${apiBase}/api/health`);
    const enabled = health.status === 200 && typeof health.body === 'object' && health.body !== null
      && (health.body as { enabled?: unknown }).enabled === true;
    if (!enabled) {
      setStatus('Live runs are disabled right now. Every case has a recorded result you can open.');
      return;
    }
    for (const button of document.querySelectorAll<HTMLButtonElement>('button.button-live')) {
      button.disabled = saved !== undefined;
      button.onclick = () => {
        void startLiveRun(apiBase, button.dataset.caseId ?? '', button);
      };
    }
    if (saved) offerAnotherStart(saved);
    else setStatus(READY);
  } catch {
    setStatus('Live runs are unavailable right now. Every case has a recorded result you can open.');
  }
}

export async function startLiveRun(apiBase: string, caseId: string, button: HTMLButtonElement): Promise<void> {
  if (button.disabled || !isCaseLabCaseId(caseId)) return;
  lockStarts(true);
  let id: string;
  try {
    id = newRequestId();
  } catch {
    setStatus('This browser could not create a request ID. No request was sent.');
    return;
  }
  const link = showAddress(resultAddress(id, caseId));
  link.focus();
  if (!replaceFragment(link.search)) {
    setStatus('Could not save this address in browser history. No request was sent. Starts are disabled.');
    return;
  }
  setStatus(`Starting ${caseLabCase(caseId).title}…`);

  // Returning from the back-forward cache must never redirect on a late reply.
  let left = false;
  const unconfirmed = () => {
    setStatus(`Start unconfirmed. ${CHECK_FIRST}`);
    offerAnotherStart(link);
  };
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
    setStatus(`Start accepted. ${CHECK_FIRST}`);
    offerAnotherStart(link);
    window.location.assign(link.href);
    return;
  }
  link.closest('p')!.remove();
  const wait = reply.retryAfterSeconds ?? 0;
  const retry = wait > 0 ? ` Try again in about ${Math.ceil(wait / 60)} minutes.` : '';
  const reason = `Live run refused: ${reply.error}.`;
  if (!replaceFragment('')) {
    setStatus(`${reason} Cannot clear the address from browser history. Starts remain disabled.`);
    return;
  }
  setStatus(`${reason}${retry} The recorded result stays available.`);
  if (!wait) lockStarts(false);
  else setTimeout(() => {
    setStatus(`${reason} You can try again now.`);
    lockStarts(false);
  }, wait * 1000);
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
  text.textContent = `This site uses ${tools.map((tool) => TOOL_NAMES[tool]).join(' and ')} to count visits and see how the Case Lab is used. Nothing is stored before you accept.`;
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
