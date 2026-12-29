import { readJson } from './read-json.js';
import { isRecord } from './util.js';

const API_BASE = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1_024 * 1_024;

export type WorkflowRunStatus =
  | 'queued'
  | 'in_progress'
  | 'completed'
  | 'waiting'
  | 'requested'
  | 'pending'
  | string;

export interface WorkflowRunSummary {
  readonly id: number;
  readonly displayTitle: string;
  readonly status: WorkflowRunStatus;
  readonly conclusion: string | null;
  readonly createdAt: string;
  readonly htmlUrl: string;
}

export interface GitHubDispatchClient {
  listWorkflowRuns(workflowFile: string, options: { since: Date; signal?: AbortSignal }): Promise<WorkflowRunSummary[]>;
  dispatchWorkflow(workflowFile: string, ref: string, inputs: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<void | number>;
}

/** Never carries the response body or the token: bodies can name the token owner. */
export class GitHubDispatchError extends Error {
  constructor(
    readonly operation: 'list-runs' | 'dispatch',
    readonly status: number | 'timeout' | 'network' | 'invalid-response',
    readonly retryAfterSeconds?: number,
  ) {
    super(`GitHub ${operation} failed with ${status}`);
    this.name = 'GitHubDispatchError';
  }
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface GitHubDispatchClientOptions {
  readonly repository: string;
  readonly token: string;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
}

function summarize(value: unknown, repo: string, workflow: string): WorkflowRunSummary {
  if (
    !isRecord(value)
    || typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id <= 0
    || typeof value.display_title !== 'string'
    || typeof value.status !== 'string' || !['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending'].includes(value.status)
    || (value.head_branch !== undefined && value.head_branch !== 'main')
    || (value.path !== undefined && value.path !== '.github/workflows/' + workflow)
    || (value.repository !== undefined && (!isRecord(value.repository) || value.repository.full_name !== repo))
    || (value.conclusion !== null && typeof value.conclusion !== 'string')
    || typeof value.created_at !== 'string'
    || !Number.isFinite(Date.parse(value.created_at))
    || new Date(value.created_at).toISOString() !== value.created_at.replace(/(T\d\d:\d\d:\d\d)Z$/u, '$1.000Z')
    || typeof value.html_url !== 'string' || value.html_url !== `https://github.com/${repo}/actions/runs/${value.id}`
  ) {
    throw new GitHubDispatchError('list-runs', 'invalid-response');
  }
  return {
    id: value.id,
    displayTitle: value.display_title,
    status: value.status,
    conclusion: value.conclusion,
    createdAt: value.created_at,
    htmlUrl: value.html_url,
  };
}

export function createGitHubDispatchClient(options: GitHubDispatchClientOptions): GitHubDispatchClient {
  if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/u.test(options.repository)) {
    throw new RangeError('repository must be owner/name');
  }
  if (typeof options.token !== 'string' || options.token.length === 0) {
    throw new RangeError('token must be a non-empty string');
  }
  const fetchImpl: FetchLike = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const headers = Object.freeze({
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${options.token}`,
    'X-GitHub-Api-Version': API_VERSION,
    'User-Agent': 'sutura-case-lab',
  });

  async function request(
    operation: 'list-runs' | 'dispatch',
    method: 'GET' | 'POST',
    path: string,
    deadline?: AbortSignal,
    body?: string,
  ): Promise<unknown> {
    const controller = new AbortController();
    const signal = deadline ? AbortSignal.any([controller.signal, deadline]) : controller.signal;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      signal.throwIfAborted();
      const init: RequestInit = {
        method,
        headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        signal, redirect: 'error',
        ...(body === undefined ? {} : { body }),
      };
      const response = await fetchImpl(`${API_BASE}${path}`, init);
      if (response.status !== 200 || signal.aborted) {
        void response.body?.cancel().catch(() => undefined);
        signal.throwIfAborted();
        if (method === 'POST' && response.status === 204) return;
        const wait = response.headers.get('retry-after') ?? '';
        const seconds = /^\d+$/u.test(wait) ? Number(wait) : Math.ceil((Date.parse(wait) - Date.now()) / 1000);
        throw new GitHubDispatchError(operation, response.ok ? 'invalid-response' : response.status,
          Number.isSafeInteger(seconds) && seconds > 0 ? seconds : undefined);
      }
      const result = await readJson(response, MAX_RESPONSE_BYTES);
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (error instanceof GitHubDispatchError) throw error;
      if (error instanceof SyntaxError) throw new GitHubDispatchError(operation, 'invalid-response');
      const name = (error as { name?: unknown }).name;
      throw new GitHubDispatchError(operation, signal.aborted || name === 'AbortError' ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async listWorkflowRuns(workflowFile, { since, signal }) {
      const created = `>=${since.toISOString()}`;
      const query = new URLSearchParams({ event: 'workflow_dispatch', per_page: '100', created });
      const parsed = await request(
        'list-runs',
        'GET',
        `/repos/${options.repository}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?${query.toString()}`, signal,
      );
      if (!isRecord(parsed) || !Array.isArray(parsed.workflow_runs) || parsed.total_count !== parsed.workflow_runs.length
        || parsed.workflow_runs.some(run => !isRecord(run) || (run.event !== 'workflow_dispatch' && run.event !== 'workflow_run'))) {
        throw new GitHubDispatchError('list-runs', 'invalid-response');
      }
      const runs = parsed.workflow_runs.filter(run => run.event === 'workflow_dispatch')
        .map(row => summarize(row, options.repository, workflowFile));
      if (new Set(runs.map(run => run.id)).size !== runs.length) throw new GitHubDispatchError('list-runs', 'invalid-response');
      return runs;
    },
    async dispatchWorkflow(workflowFile, ref, inputs, signal) {
      const data = await request(
        'dispatch',
        'POST',
        `/repos/${options.repository}/actions/workflows/${encodeURIComponent(workflowFile)}/dispatches`,
        signal, JSON.stringify({ ref, return_run_details: true, inputs }),
      );
      if (data === undefined) return;
      const id = isRecord(data) ? data.workflow_run_id : undefined;
      if (!isRecord(data) || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1
        || data.run_url !== `${API_BASE}/repos/${options.repository}/actions/runs/${id}`
        || data.html_url !== `https://github.com/${options.repository}/actions/runs/${id}`) {
        throw new GitHubDispatchError('dispatch', 'invalid-response');
      }
      return id;
    },
  };
}
