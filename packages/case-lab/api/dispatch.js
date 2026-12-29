import { corsHeaders, dispatchDeadline, refusal } from '../dist/dispatcher.js';
import { answer, send } from './_handler.js';

const MAX_BODY_BYTES = 1_024;
class BodyTooLarge extends Error {}

// Preserve the original wire bytes. A parsed object loses duplicate keys and whitespace.
async function readBody(request, signal) {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) throw new BodyTooLarge();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks = [];
  let total = 0;
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        cancel();
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

export async function dispatchWithin(request, timeoutMs) {
  const deadline = dispatchDeadline(timeoutMs);
  request.signal.addEventListener('abort', deadline.cancel, { once: true });
  if (request.signal.aborted) deadline.cancel();
  try {
    let body;
    try {
      body = await readBody(request, deadline.signal);
      deadline.check();
    } catch (error) {
      const cors = corsHeaders(process.env.CASE_LAB_SITE_ORIGIN);
      if (deadline.signal.aborted) return send(refusal(408, 'request body timed out', cors));
      if (error instanceof BodyTooLarge) return send(refusal(413, 'request exceeds 1 KiB', cors));
      return send(refusal(400, 'request body could not be read', cors));
    }
    return await answer('/api/dispatch', request, body, deadline);
  } finally {
    request.signal.removeEventListener('abort', deadline.cancel);
    deadline.dispose();
  }
}

export default { fetch: request => dispatchWithin(request) };
