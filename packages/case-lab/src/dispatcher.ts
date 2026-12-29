import { randomBytes } from 'node:crypto';

import { CaseLabRequestError } from './cases.js';
import { GitHubDispatchError, type GitHubDispatchClient } from './github.js';
import {
  CASE_LAB_LIMITS,
  caseLabDispatchDecision,
  retryAfterSeconds,
  runsInLastHour,
  runsToday,
  type CaseLabRefusalReason,
} from './limits.js';
import { liveRequestId, resultAddress } from './labels.js';
import { parseDispatchEnvelope } from './request.js';

export const DEMO_REPOSITORY = 'juan294/sutura-demo';
export const CASE_LAB_WORKFLOW_FILE = 'case-lab.yml';
export const CASE_LAB_WORKFLOW_REF = 'main';

/** Names that must never be configured where the public dispatcher runs. */
export const FORBIDDEN_DISPATCHER_ENV = Object.freeze([
  'NEBIUS_API_KEY',
  'CONTREE_TOKEN',
  'CONTREE_PROJECT',
  'TAVILY_API_KEY',
  'OPENAI_API_KEY',
  'TYPESAFE_API_KEY',
  'GITHUB_TOKEN',
  'GH_TOKEN',
] as const);

const SITE_ORIGIN = /^https:\/\/[A-Za-z0-9.-]+$/u;
const DAY_MS = 24 * 60 * 60 * 1_000;

export class CaseLabConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CaseLabConfigurationError';
  }
}

export interface CaseLabEnvironment {
  readonly token: string;
  readonly enabled: boolean;
  readonly release: { readonly version: string; readonly actionSha: string };
  readonly siteOrigin: string | undefined;
}

export interface ReleaseIdentity {
  readonly version: string;
  readonly actionSha: string;
}

export function caseLabEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  release: ReleaseIdentity,
): CaseLabEnvironment {
  for (const name of FORBIDDEN_DISPATCHER_ENV) {
    if (env[name] !== undefined) {
      throw new CaseLabConfigurationError(`${name} must not be configured on the Case Lab dispatcher`);
    }
  }
  const token = env.CASE_LAB_GITHUB_TOKEN;
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new CaseLabConfigurationError('CASE_LAB_GITHUB_TOKEN must be set');
  }
  if (!/^[a-f0-9]{40}$/u.test(release.actionSha) || release.version.length === 0) {
    throw new CaseLabConfigurationError('release.json must name a version and an exact 40-character actionSha');
  }
  const siteOrigin = env.CASE_LAB_SITE_ORIGIN;
  if (siteOrigin !== undefined && !SITE_ORIGIN.test(siteOrigin)) {
    throw new CaseLabConfigurationError('CASE_LAB_SITE_ORIGIN must be an https origin without a path');
  }
  return {
    token,
    enabled: env.CASE_LAB_ENABLED === 'true',
    release,
    siteOrigin,
  };
}

export interface CaseLabHttpRequest {
  readonly method: string;
  readonly path: string;
  readonly contentType: string | undefined;
  readonly body: string;
  readonly deadline?: ReturnType<typeof dispatchDeadline>;
}

export interface CaseLabHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
}

export interface CaseLabHandlerDependencies {
  readonly github: GitHubDispatchClient;
  readonly now?: () => Date;
  readonly randomId?: () => string;
}

export type CaseLabHandler = (request: CaseLabHttpRequest) => Promise<CaseLabHttpResponse>;

function defaultRandomId(): string {
  return randomBytes(4).toString('hex');
}

const NO_STORE = Object.freeze({ 'Cache-Control': 'no-store' });

function reply(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}): CaseLabHttpResponse {
  return { status, headers: { ...NO_STORE, ...extra }, body };
}

function refusalStatus(reason: CaseLabRefusalReason): number {
  return reason === 'disabled' ? 503 : 429;
}

export { liveRequestId };
export { MAX_REQUEST_BYTES, parseDispatchEnvelope } from './request.js';

export function dispatchDeadline(timeoutMs = 12_000) {
  const end = performance.now() + timeoutMs;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, timeoutMs);
  return {
    signal: controller.signal,
    cancel,
    dispose: () => clearTimeout(timer),
    check() {
      // Synchronous work may cross the deadline before the timer fires.
      if (performance.now() >= end) cancel();
      controller.signal.throwIfAborted();
    },
  };
}

export function corsHeaders(origin?: string): Record<string, string> {
  return origin && SITE_ORIGIN.test(origin)
    ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
}

export function refusal(status: number, error: string, cors: Record<string, string>, identity: object = {}, wait?: number) {
  const body = { state: 'refused', error, ...identity };
  return wait === undefined ? reply(status, body, cors)
    : reply(status, { ...body, retryAfterSeconds: wait }, { ...cors, 'Retry-After': String(wait) });
}

export function createCaseLabHandler(
  environment: CaseLabEnvironment,
  dependencies: CaseLabHandlerDependencies,
): CaseLabHandler {
  const now = dependencies.now ?? (() => new Date());
  const randomId = dependencies.randomId ?? defaultRandomId;
  const cors = corsHeaders(environment.siteOrigin);
  /** Serializes the check-then-dispatch section so two requests on one instance cannot both pass a limit. */
  let queue: Promise<unknown> = Promise.resolve();
  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const next = queue.then(operation, operation);
    queue = next.catch(() => undefined);
    return next;
  }

  return async function handle(request) {
    if (request.path === '/api/health' && request.method === 'GET') {
      return reply(200, {
        enabled: environment.enabled,
        limits: CASE_LAB_LIMITS,
        release: environment.release,
        demoRepository: DEMO_REPOSITORY,
        workflow: CASE_LAB_WORKFLOW_FILE,
      }, cors);
    }
    if (request.path !== '/api/dispatch') return refusal(404, 'not found', cors);
    if (request.method === 'OPTIONS') {
      return reply(204, {}, {
        ...cors,
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
    }
    if (request.method !== 'POST') return refusal(405, 'method must be POST', { ...cors, Allow: 'POST' });
    const contentType = request.contentType?.split(';')[0]?.trim().toLowerCase();
    if (contentType !== 'application/json') {
      return refusal(415, 'content-type must be application/json', cors);
    }

    let selection;
    try {
      selection = parseDispatchEnvelope(request.body);
    } catch (error) {
      if (error instanceof CaseLabRequestError) return refusal(400, error.message, cors);
      throw error;
    }
    const { caseId, requestId: supplied } = selection;
    const start = now();
    if (supplied && Math.abs(start.getTime() - Number(supplied.slice(3, 16))) > 300_000) {
      return refusal(400, 'Check your clock. The request time must be within five minutes of server time.', cors, selection);
    }
    if (!environment.enabled) return refusal(503, 'disabled', cors, selection, retryAfterSeconds('disabled', start));

    const requestId = supplied ?? liveRequestId(start, randomId);
    const identity = { caseId, requestId };
    const address = { ...identity, mode: 'live', resultPath: `/${resultAddress(requestId, caseId)}` };
    const accepted = (workflowRunId?: number | void) => reply(202, {
      ...address,
      ...(workflowRunId === undefined ? {} : { workflowRunId }),
      runsListUrl: `https://github.com/${DEMO_REPOSITORY}/actions/workflows/${CASE_LAB_WORKFLOW_FILE}`,
    }, cors);
    const deadline = request.deadline ?? dispatchDeadline();
    const { signal } = deadline;
    let submitted = false;
    let abort!: () => void;
    const expired = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
    });

    try {
      signal.throwIfAborted();
      // Only race the caller. The queue retains the operation until it actually stops.
      const operation = serialized(async () => {
        deadline.check();
        const current = now();
        const runs = await dependencies.github.listWorkflowRuns(CASE_LAB_WORKFLOW_FILE, {
          since: new Date(current.getTime() - DAY_MS), signal,
        });
        deadline.check();
        const decision = caseLabDispatchDecision({
          enabled: environment.enabled,
          activeRuns: runs.filter(run => run.status !== 'completed').length,
          runsInLastHour: runsInLastHour(runs, current),
          runsToday: runsToday(runs, current),
        });
        if (supplied) {
          const prior = runs.filter(run => run.displayTitle.includes(requestId));
          if (prior.some(run => run.displayTitle !== `Case Lab ${requestId} ${caseId}`)) {
            return refusal(409, 'This request ID already belongs to a different case.', cors, identity);
          }
          // Multiple stale writers can race. The reader checks the durable claim.
          if (prior.length) return accepted(prior.length === 1 ? prior[0]?.id : undefined);
        }
        if (!decision.allowed) {
          return refusal(refusalStatus(decision.reason), decision.reason, cors, identity, retryAfterSeconds(decision.reason, current));
        }
        deadline.check();
        submitted = true;
        const id = await dependencies.github.dispatchWorkflow(CASE_LAB_WORKFLOW_FILE, CASE_LAB_WORKFLOW_REF, {
          'case-id': caseId,
          'request-id': requestId,
        }, signal);
        deadline.check();
        return accepted(id);
      });
      return await Promise.race([operation, expired]);
    } catch (error) {
      const upstream = error instanceof GitHubDispatchError ? error : undefined;
      const status = upstream?.status;
      const rejected = upstream?.operation === 'dispatch' && typeof status === 'number'
        && status >= 400 && status < 500 && status !== 408;
      if (submitted && !rejected) {
        return reply(502, { ...address, state: 'unknown', error: 'Start unconfirmed. Check this address before starting again.' }, cors);
      }
      const reason = submitted ? 'dispatch failed; no run was started' : 'run accounting is unavailable; no run was started';
      return refusal(status === 429 ? 429 : 502, reason, cors, identity, upstream?.retryAfterSeconds);
    } finally {
      signal.removeEventListener('abort', abort);
      if (!request.deadline) deadline.dispose();
    }
  };
}
