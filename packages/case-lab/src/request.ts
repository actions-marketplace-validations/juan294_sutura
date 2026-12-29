import { caseLabCase, CaseLabRequestError, type CaseLabCaseId } from './cases.js';
import { LIVE_REQUEST_ID_PATTERN } from './labels.js';
import { isRecord } from './util.js';

/** A request is one small JSON text. Anything larger is not a case selection. */
export const MAX_REQUEST_BYTES = 256;
/** Longer than any server-defined id; the object form is bounded here before the id is compared. */
export const MAX_CASE_ID_LENGTH = 64;

export interface CaseLabRequest {
  readonly caseId: CaseLabCaseId;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

/**
 * Accept exactly `{ caseId: <server-defined id> }`. Every other key, including
 * repository names, refs, commands, patches, and free text, is rejected before
 * any I/O happens.
 */
export function parseCaseLabRequest(body: unknown): CaseLabRequest {
  if (!isPlainObject(body)) {
    throw new CaseLabRequestError('request must be a JSON object with one caseId field');
  }
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'caseId') {
    throw new CaseLabRequestError('request accepts only caseId');
  }
  if (typeof body.caseId !== 'string') {
    throw new CaseLabRequestError('caseId must be a string');
  }
  if (body.caseId.length > MAX_CASE_ID_LENGTH) {
    throw new CaseLabRequestError(`caseId exceeds ${MAX_CASE_ID_LENGTH} characters`);
  }
  return { caseId: caseLabCase(body.caseId).id };
}

function requestValue(text: string): unknown {
  if (typeof text !== 'string') {
    throw new CaseLabRequestError('request must be a JSON object with one caseId field');
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_REQUEST_BYTES) {
    throw new CaseLabRequestError(`request exceeds ${MAX_REQUEST_BYTES} bytes`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CaseLabRequestError('request must be a JSON object with one caseId field');
  }
}

export function parseCaseLabRequestText(text: string): CaseLabRequest {
  return parseCaseLabRequest(requestValue(text));
}

export function parseDispatchEnvelope(text: string): CaseLabRequest & { requestId?: string } {
  const value = requestValue(text);
  if (!isPlainObject(value)) return parseCaseLabRequest(value);
  // Only these two string values are permitted. Neither can contain a colon.
  // JSON.parse alone collapses duplicate fields, even escaped copies of a key.
  if (text.split(':').length !== Object.keys(value).length + 1) {
    throw new CaseLabRequestError('request must have unique fields');
  }
  if (!Object.hasOwn(value, 'requestId')) return parseCaseLabRequest(value);
  const { requestId, ...selection } = value;
  if (typeof requestId !== 'string' || !LIVE_REQUEST_ID_PATTERN.test(requestId)) {
    throw new CaseLabRequestError('invalid requestId');
  }
  return { ...parseCaseLabRequest(selection), requestId };
}
