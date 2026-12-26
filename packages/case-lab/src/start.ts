import { resultAddress } from './labels.js';
import { readJson } from './read-json.js';

type StartReply =
  | { state: 'accepted'; workflowRunId?: number }
  | { state: 'refused'; error: string; retryAfterSeconds?: number }
  | { state: 'unknown' };

/** A lost response can hide a successful write. Only the dispatcher can confirm refusal. */
export async function sendStart(apiBase: string, caseId: string, requestId: string, send = fetch): Promise<StartReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  const unknown = { state: 'unknown' } as const;
  try {
    const response = await send(`${apiBase}/api/dispatch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      cache: 'no-store', redirect: 'error', signal: controller.signal, body: JSON.stringify({ caseId, requestId }),
    });
    const data = await readJson(response, 16_384);
    if (!data || typeof data !== 'object' || controller.signal.aborted) return unknown;
    const body = data as Record<string, unknown>;
    const { state, workflowRunId, error, retryAfterSeconds } = body;
    if (response.status === 202 && (state === undefined || state === 'accepted') && body.caseId === caseId
      && body.requestId === requestId && body.mode === 'live' && body.resultPath === '/' + resultAddress(requestId, caseId)) {
      if (workflowRunId === undefined) return { state: 'accepted' };
      if (typeof workflowRunId === 'number' && Number.isSafeInteger(workflowRunId) && workflowRunId > 0) {
        return { state: 'accepted', workflowRunId };
      }
    }
    if (response.status >= 400 && state === 'refused' && typeof error === 'string' && error.length > 0
      && (body.requestId === undefined || body.requestId === requestId) && (body.caseId === undefined || body.caseId === caseId)) {
      if (retryAfterSeconds === undefined) return { state, error };
      if (typeof retryAfterSeconds === 'number' && Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds >= 0) {
        return { state, error, retryAfterSeconds };
      }
    }
    return unknown;
  } catch {
    return unknown;
  } finally {
    clearTimeout(timer);
  }
}
