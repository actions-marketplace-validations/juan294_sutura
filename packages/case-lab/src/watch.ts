/// <reference lib="dom" />
import { CASE_LAB_CASES, CASE_LAB_CASE_IDS } from './cases.js';
import { readJson } from './read-json.js';
import { isRenderableResult, renderPendingBody, renderResultBody, resultPageTitle } from './render.js';

const repo = 'juan294/sutura-demo';
const actions = `https://api.github.com/repos/${repo}/actions`;
const list = `${actions}/workflows/case-lab.yml/runs?event=workflow_dispatch&per_page=30`;
const workflow = `https://github.com/${repo}/actions/workflows/case-lab.yml`;

class RateLimit {
  until = 0;
  private fallback = 60_000;

  observe(response: Response): void {
    if (response.status !== 429 && response.status !== 403) {
      this.fallback = 60_000;
      return;
    }
    const now = Date.now();
    const retry = response.headers.get('retry-after');
    const advised = retry && /^\d+$/u.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? '');
    const reset = response.headers.get('x-ratelimit-remaining') === '0'
      ? Number(response.headers.get('x-ratelimit-reset')) * 1000 : 0;
    this.until = Math.max(advised || 0, reset || 0);
    if (this.until <= now) this.until = now + this.fallback;
    this.fallback = Math.min(this.fallback * 2, 300_000);
  }
}

interface Run {
  id: number;
  display_title: string;
  repository?: { full_name?: string; id?: number };
  run_attempt?: number;
  event: string;
  path: string;
  status: string;
  conclusion?: string;
}

function identify(value: unknown, request: string, expected?: string) {
  const run = value as Run | null;
  if (!run || !Number.isSafeInteger(run.id) || run.id <= 0 || run.repository?.full_name !== repo
    || run.event !== 'workflow_dispatch' || run.path !== '.github/workflows/case-lab.yml') return;
  const item = CASE_LAB_CASES.find(c => run.display_title === `Case Lab ${request} ${c.id}`);
  if (item && (!expected || expected === item.id)) return { run, item };
}

export function watchLiveResult(id: string, root: HTMLElement, siteRoot: string): () => void {
  const raw = `https://raw.githubusercontent.com/juan294/sutura-demo/case-lab-results/results/${id}.json`;
  const query = new URLSearchParams(window.location.search);
  let expected = CASE_LAB_CASE_IDS.find(key => key === query.get('case'));
  let hint = Number(query.get('run'));
  let bound: number | undefined;
  let owner: number | undefined;
  const needsOwner = query.get('v') === '2';
  let claiming = false;
  let completed = 0;
  let outcome = '';
  let last = '';
  let lists = 0;
  let checks = 0;
  const start = Date.now();
  const end = start + 50 * 60_000;
  const rawLimit = new RateLimit();
  const apiLimit = new RateLimit();
  let active = new AbortController();
  let stopped = false;
  let manual = false;
  let deadline: ReturnType<typeof setTimeout>;
  let nextRaw: ReturnType<typeof setTimeout>;
  let nextStatus: ReturnType<typeof setTimeout>;

  root.innerHTML = renderPendingBody({ requestId: id, caseTitle: undefined, status: 'Checking for a result…' });
  const status = root.querySelector<HTMLElement>('#live-status')!;
  const link = document.createElement('a');
  link.href = workflow;
  link.textContent = 'View workflows on GitHub';
  const catalog = document.createElement('a');
  catalog.href = siteRoot;
  catalog.textContent = 'Open recorded cases';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'button';
  retry.textContent = 'Check again';
  const nav = document.createElement('p');
  nav.className = 'actions';
  nav.append(link, catalog);
  root.append(nav);

  function pause() {
    active.abort();
    reading = false;
    claiming = false;
    clearTimeout(deadline);
    clearTimeout(nextRaw);
    clearTimeout(nextStatus);
  }
  function dispose() {
    pause();
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('pagehide', pause);
    window.removeEventListener('pageshow', resume);
    window.removeEventListener('online', reconnect);
    retry.onclick = null;
  }
  function finish(reason: string) {
    pause();
    stopped = true;
    manual = false;
    if (!retry.isConnected) nav.append(retry);
    retry.removeAttribute('aria-disabled');
    status.textContent = `${reason} Check again only reads this address.`;
  }
  function finalMessage() {
    return `${outcome || 'Stopped waiting.'} ${last}`;
  }

  async function get(url: string, limit: RateLimit, signal: AbortSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await fetch(url, { signal: AbortSignal.any([signal, controller.signal]), cache: 'no-store' });
      if (signal.aborted || expired()) return;
      limit.observe(response);
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => undefined);
        return { status: response.status, body: undefined };
      }
      const body = await readJson(response, 4 * 1024 * 1024, url === raw);
      return { status: response.status, body };
    } catch (error) {
      return { status: error instanceof SyntaxError ? 200 : 0, body: undefined };
    } finally {
      clearTimeout(timer);
    }
  }

  function show(body: unknown) {
    if (!isRenderableResult(body, expected ? [expected] : CASE_LAB_CASE_IDS) || body.requestId !== id || body.mode !== 'live') return false;
    const item = CASE_LAB_CASES.find(c => c.id === body.caseId)!;
    const view = document.createElement('template');
    view.innerHTML = renderResultBody(body, item);
    document.title = resultPageTitle(body, item);
    const focused = nav.contains(document.activeElement);
    root.replaceChildren(view.content);
    if (focused) {
      root.tabIndex = -1;
      root.focus();
    }
    dispose();
    return true;
  }

  function scheduleRaw(at: number) {
    clearTimeout(nextRaw);
    const due = Math.max(at, rawLimit.until);
    if (completed && due > completed + 45_000) {
      nextRaw = setTimeout(() => finish(finalMessage()), Math.max(0, completed + 45_000 - Date.now()));
    } else if (due < end) nextRaw = setTimeout(() => void result(), Math.max(0, due - Date.now()));
  }

  function expired() {
    if (manual || Date.now() < end) return false;
    finish(finalMessage());
    return true;
  }

  let probe = 0;
  let reading = false;
  async function result(first = false) {
    const signal = active.signal;
    if (expired()) return;
    if (claiming) return scheduleRaw(Date.now() + 1000);
    if (!window.navigator.onLine && probe > Date.now() && !manual) {
      scheduleRaw(probe);
    } else if (rawLimit.until > Date.now()) {
      if (manual) return finish(finalMessage());
      scheduleRaw(rawLimit.until);
    } else {
      if (!window.navigator.onLine) probe = Date.now() + 60_000;
      reading = true;
      const response = await get(raw, rawLimit, signal);
      if (signal.aborted || expired()) return;
      reading = false;
      if (response?.status === 200) {
        try {
          if (show(response.body)) return;
        } catch { /* Leave the pending view intact. */ }
        last = 'The published result is invalid for this request.';
      } else if (rawLimit.until > Date.now()) {
        last = `The result server reached its rate limit. Retry after ${new Date(rawLimit.until).toLocaleTimeString()}.`;
      } else {
        last = response?.status === 404 ? 'No result was available at the last check.' : 'The result could not be reached.';
      }
      if (manual || (completed && Date.now() >= completed + 45_000)) return finish(finalMessage());
      const now = Date.now();
      status.textContent = response?.status === 404 ? 'Waiting for the workflow to publish the result…' : `${last} Checking again shortly.`;
      const interval = now - start < 240_000 && window.navigator.onLine ? 15_000 : 60_000;
      scheduleRaw(completed ? completed + (now < completed + 15_000 ? 15_000 : 45_000) : now + interval);
    }
    if (first && !completed) void discover();
  }

  async function claimOwner(signal: AbortSignal) {
    if (reading || checks >= 36 || rawLimit.until > Date.now()) return;
    claiming = true;
    const claim = await get(raw.replace('/results/', '/requests/'), rawLimit, signal);
    if (signal.aborted) return;
    claiming = false;
    const record = claim?.body as Record<string, unknown> | undefined;
    const parent = Number(record?.parentRunId);
    if (record?.schemaVersion !== 'sutura-case-lab-claim-v1' || record.requestId !== id
        || !Number.isSafeInteger(parent) || parent < 1 || record.parentAttempt !== 1 || apiLimit.until > Date.now()) return;
    checks++;
    const response = await get(`${actions}/runs/${parent}`, apiLimit, signal);
    const match = identify(response?.body, id, expected);
    if (match?.run.id === parent && match.run.run_attempt === 1 && match.item.id === record.caseId
        && Number.isSafeInteger(record.repositoryId) && match.run.repository?.id === record.repositoryId) return match;
  }

  async function discover() {
    const signal = active.signal;
    if (expired() || checks >= 36 || (!bound && lists >= 3)) return;
    if (!window.navigator.onLine) {
      nextStatus = setTimeout(() => void discover(), 60_000);
      return;
    }
    if (apiLimit.until > Date.now()) {
      if (apiLimit.until < end) nextStatus = setTimeout(() => void discover(), apiLimit.until - Date.now());
      return;
    }
    const target = bound ?? (Number.isSafeInteger(hint) && hint > 0 ? hint : undefined);
    hint = 0;
    if (!target) lists++;
    checks++;
    const response = await get(target ? `${actions}/runs/${target}` : list, apiLimit, signal);
    if (signal.aborted || expired()) return;
    const runs = target ? [response?.body] : (response?.body as { workflow_runs?: unknown })?.workflow_runs;
    const matches = Array.isArray(runs) ? runs.map(run => identify(run, id, expected)).filter(hit => hit !== undefined) : [];
    let match = matches.length === 1 ? matches[0] : undefined;
    if (target && match?.run.id !== target) match = undefined;
    if (!owner && (matches.length > 1 || (needsOwner && match?.run.status === 'completed'))) {
      if (reading) {
        nextStatus = setTimeout(() => void discover(), 1000);
        return;
      }
      match = await claimOwner(signal);
      if (signal.aborted || expired()) return;
      owner = match?.run.id;
      if (!owner && needsOwner) {
        link.href = workflow;
        link.textContent = 'View workflows on GitHub';
        completed = Date.now();
        outcome = 'Request ownership could not be confirmed.';
        if (!reading) scheduleRaw(completed + 15_000);
        return;
      }
    }
    if (match) {
      bound = match.run.id;
      expected = match.item.id;
      link.href = `https://github.com/${repo}/actions/runs/${bound}`;
      link.textContent = 'Watch the workflow run on GitHub';
      root.querySelector('h1')!.textContent = match.item.title;
      if (match.run.status === 'completed') {
        completed = Date.now();
        const conclusion = match.run.conclusion;
        outcome = conclusion === 'failure' ? 'Workflow failed.' : conclusion === 'cancelled' ? 'Workflow was cancelled.'
          : conclusion === 'success' ? 'Workflow succeeded.' : 'Workflow completed.';
        if (!reading) scheduleRaw(completed + 15_000);
        return;
      }
    }
    if (target && !bound) return void discover();
    const elapsed = Date.now() - start;
    const next = elapsed < 30_000 ? 30_000 : (Math.floor(elapsed / 90_000) + 1) * 90_000;
    nextStatus = setTimeout(() => void discover(), next - elapsed);
  }

  function resume() {
    if (!active.signal.aborted || stopped || document.hidden) return;
    if (manual || Date.now() >= end || (completed && Date.now() > completed + 45_000)) return finish(finalMessage());
    active = new AbortController();
    deadline = setTimeout(() => finish(finalMessage()), end - Date.now());
    void result(true);
  }
  function visibility() {
    if (document.hidden) pause();
    else resume();
  }
  function reconnect() {
    if (!stopped && !active.signal.aborted && !reading && !completed) {
      probe = 0;
      scheduleRaw(Date.now());
    }
  }
  retry.onclick = () => {
    if (!stopped) return;
    stopped = false;
    manual = true;
    retry.setAttribute('aria-disabled', 'true');
    active = new AbortController();
    void result();
  };
  window.addEventListener('pagehide', pause);
  window.addEventListener('pageshow', resume);
  window.addEventListener('online', reconnect);
  document.addEventListener('visibilitychange', visibility);
  active.abort();
  resume();
  return dispose;
}
