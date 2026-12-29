import { RETIRED_VERIFIED_MODELS } from '../config.js';
import { BudgetExceededError } from '../engine/repair-budget.js';
import type { Diagnosis, FailureClass } from '../domain.js';
import { extractJson } from '../llm/json.js';
import type { TierLlm } from '../llm/types.js';
import { redactExternalMessages } from '../security/external-text.js';
import { FAILURE_TAXONOMY, LOCAL_RELATIVE_MODULE_ERROR } from '../taxonomy.js';
import { boundedTail, boundedTailWithHeader, type HeaderBlockLine } from '../text/bounded-tail.js';

const FAILURE_CLASSES = Object.freeze(
  Object.keys(FAILURE_TAXONOMY) as FailureClass[],
);
const COMPETING_FAILURE_CLASSES = [
  'typecheck', 'lint', 'test-assertion', 'test-bug', 'flaky-timing', 'env-config', 'infra',
] as const;
const LOG_BOUNDS = { maxLines: 200, maxCharacters: 20_000, maxBytes: 20_000 };
const EXCERPT_BOUNDS = { ...LOG_BOUNDS, maxLines: 20 };

export type DiagnosisLlm = TierLlm<'nano'>;

/** Output cap for the current Nano model, reasoning included. */
export const CLASSIFICATION_MAX_TOKENS = 16_384;

export type MechanicalDiagnosis = Omit<Diagnosis, 'grounding'>;

export class ClassificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ClassificationError';
  }
}

function githubLogPayload(line: string): string {
  const finalField = line.slice(line.lastIndexOf('\t') + 1).trim();
  return finalField
    .replace(/^\d{4}-\d{2}-\d{2}T\S+Z\s+/, '')
    .replace(/^##\[(?:group|endgroup)\]/, '')
    .trim();
}

const COMMAND_HEADER = /^(?:Run|\$)\s+(\S.*)$/;
const ACTION_REFERENCE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@\S+$/u;
const ANSI_SGR = /\x1b\[[0-9;]*m/gu;

/** An Action identity is context for refusal, never a shell execution command. */
export function externalActionReference(line: string): string | undefined {
  const command = COMMAND_HEADER.exec(githubLogPayload(line))?.[1];
  return command !== undefined && ACTION_REFERENCE.test(command) ? command : undefined;
}

export function isCommandHeader(line: string): boolean {
  const field = line.slice(line.lastIndexOf('\t') + 1).trim();
  const unstamped = field.replace(/^\d{4}-\d{2}-\d{2}T\S+Z\s+/, '');
  // In native runner logs only its Run group identifies the executed script.
  // A timestamped "Run <build command> and commit ..." is remediation prose,
  // even when it resembles the shorthand headers used by plain-text fixtures.
  if (unstamped !== field && !unstamped.startsWith('##[group]Run ')) return false;
  const matched = COMMAND_HEADER.exec(githubLogPayload(line));
  return matched !== null && externalActionReference(line) === undefined;
}

/** Where a `Run` header's script echo ends, as `shellScriptCommand` reads it. */
function scriptBlockLine(raw: string): HeaderBlockLine {
  if (raw.includes('##[endgroup]') || isCommandHeader(raw)) return 'abort';
  const line = githubLogPayload(raw).replace(ANSI_SGR, '').trim();
  if (line.startsWith('shell:')) return 'end';
  return line.startsWith('env:') || line.startsWith('with:') ? 'abort' : 'continue';
}

export function boundedCommandLog(log: string): string {
  return boundedTailWithHeader(log, LOG_BOUNDS, isCommandHeader, scriptBlockLine);
}

function shellScriptCommand(lines: readonly string[], headerIndex: number): string | null {
  const script: string[] = [];
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const raw = lines[index] ?? '';
    if (raw.includes('##[endgroup]')) break;
    const line = githubLogPayload(raw).replace(ANSI_SGR, '').trim();
    if (line.startsWith('shell:')) return script.length > 0 ? script.join('\n') : null;
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('env:') || line.startsWith('with:')) break;
    script.push(line);
  }
  return null;
}

function failingCommand(log: string): string {
  const lines = log.split(/\r?\n/);
  let command = '';

  for (let index = 0; index < lines.length; index += 1) {
    const line = githubLogPayload(lines[index] ?? '');
    const runMatch = COMMAND_HEADER.exec(line);
    if (runMatch?.[1] && isCommandHeader(lines[index] ?? '')) {
      const header = runMatch[1].trim();
      command = shellScriptCommand(lines, index) ??
        (header.startsWith('#') ? '' : header);
      continue;
    }

    const scriptHeader = /^>\s+(\S+)\s+(?:typecheck|lint|test|build)(?:\s+\S+)?$/.exec(line);
    const packageToken = scriptHeader?.[1] ?? '';
    const packageAt = packageToken.indexOf('@', 1);
    if (packageAt > 0 && packageAt < packageToken.length - 1) {
      const nextLine = lines
        .slice(index + 1)
        .map(githubLogPayload)
        .find(Boolean);
      const nestedCommand = /^>\s+(\S.*)$/.exec(nextLine ?? '');
      if (nestedCommand?.[1]) {
        command = nestedCommand[1].trim();
      }
    }
  }

  return command || 'unknown';
}

function bestTaxonomyMatch(log: string): {
  failureClass: FailureClass;
  matched: string[];
} {
  if (hasLocalRelativeModuleFailure(log)) {
    return { failureClass: 'build', matched: [LOCAL_RELATIVE_MODULE_ERROR.source] };
  }
  let bestClass: FailureClass = 'infra';
  let bestMatches: string[] = [];

  for (const failureClass of FAILURE_CLASSES) {
    const matched = FAILURE_TAXONOMY[failureClass].signatures
      .filter((signature) => signature.test(log))
      .map((signature) => signature.source);
    if (matched.length > bestMatches.length) {
      bestClass = failureClass;
      bestMatches = matched;
    }
  }

  return { failureClass: bestClass, matched: bestMatches };
}

function hasLocalRelativeModuleFailure(log: string): boolean {
  if (!LOCAL_RELATIVE_MODULE_ERROR.test(log)) return false;
  return COMPETING_FAILURE_CLASSES
    .every((failureClass) => !FAILURE_TAXONOMY[failureClass].signatures.some((signature) => signature.test(log)));
}

export function classifyMechanically(logExcerpt: string): MechanicalDiagnosis {
  const boundedLog = boundedCommandLog(logExcerpt);
  const { failureClass, matched } = bestTaxonomyMatch(boundedLog);

  return {
    class: failureClass,
    confidence: matched.length === 0 ? 0 : Math.min(0.95, 0.65 + matched.length * 0.1),
    signals: [
      `mechanical:${failureClass}`,
      ...matched.map((signature) => `signature:${signature}`),
    ],
    failingCmd: failingCommand(boundedLog),
    errorExcerpt: boundedTail(boundedLog, EXCERPT_BOUNDS).trim(),
  };
}

function taxonomyPrompt(): string {
  const taxonomy = Object.fromEntries(
    FAILURE_CLASSES.map((failureClass) => [
      failureClass,
      {
        signatures: FAILURE_TAXONOMY[failureClass].signatures.map(
          (signature) => signature.source,
        ),
        repairable: FAILURE_TAXONOMY[failureClass].repairable,
        notes: FAILURE_TAXONOMY[failureClass].notes,
      },
    ]),
  );

  return [
    'Classify the CI failure using only this public taxonomy.',
    'Return one JSON object with class, confidence, signals, failingCmd, and errorExcerpt.',
    'confidence must be from 0 to 1. Do not include hidden reasoning.',
    JSON.stringify(taxonomy),
  ].join('\n');
}

const PUBLIC_TAXONOMY_PROMPT = taxonomyPrompt();

function validateDiagnosis(value: unknown): Diagnosis {
  if (typeof value !== 'object' || value === null) {
    throw new Error('diagnosis must be an object');
  }

  const candidate = value as Record<string, unknown>;
  if (!FAILURE_CLASSES.includes(candidate.class as FailureClass)) {
    throw new Error('class is not in the public failure taxonomy');
  }
  if (
    typeof candidate.confidence !== 'number' ||
    !Number.isFinite(candidate.confidence) ||
    candidate.confidence < 0 ||
    candidate.confidence > 1
  ) {
    throw new Error('confidence must be a number from 0 to 1');
  }
  if (
    !Array.isArray(candidate.signals) ||
    !candidate.signals.every((signal) => typeof signal === 'string')
  ) {
    throw new Error('signals must be an array of strings');
  }
  if (typeof candidate.failingCmd !== 'string' || !candidate.failingCmd.trim()) {
    throw new Error('failingCmd must be a non-empty string');
  }
  if (typeof candidate.errorExcerpt !== 'string' || !candidate.errorExcerpt.trim()) {
    throw new Error('errorExcerpt must be a non-empty string');
  }

  return {
    class: candidate.class as FailureClass,
    confidence: candidate.confidence,
    signals: candidate.signals,
    failingCmd: candidate.failingCmd,
    errorExcerpt: candidate.errorExcerpt,
  };
}

export async function classify(
  llm: DiagnosisLlm,
  logExcerpt: string,
): Promise<Diagnosis> {
  const boundedLog = boundedCommandLog(logExcerpt);
  const mechanical = classifyMechanically(boundedLog);
  if (mechanical.failingCmd === 'unknown') {
    throw new ClassificationError(
      'CI log does not contain an observed failing command',
    );
  }
  const messages = redactExternalMessages([
    { role: 'system' as const, content: PUBLIC_TAXONOMY_PROMPT },
    { role: 'user' as const, content: boundedLog },
  ]);
  // nvidia/Nemotron-3_5-Lightning reasons before it answers. On 20 real fleet logs (2026-10-31) it
  // used 1,498-5,876 reasoning tokens, so a 2,048-token cap returned no content. With thinking
  // disabled it wrote malformed JSON for one of the 20, so it keeps thinking with room to finish.
  // Retired Nano contracts keep their recorded request shape so their bundles still replay exactly.
  const recordedNano = (RETIRED_VERIFIED_MODELS.nano as readonly string[]).includes(llm.modelId?.('nano') ?? '');
  const options = {
    maxTokens: recordedNano ? 2_048 : CLASSIFICATION_MAX_TOKENS,
    temperature: 0,
    responseFormat: { type: 'json_object' as const },
    routing: {
      failureClass: mechanical.class,
      diagnosisConfidence: mechanical.confidence,
      remainingInferenceBudgetUsd: Number.MAX_SAFE_INTEGER,
    },
  };
  let reply: { text: string };

  try {
    reply = await llm.chat('nano', messages, options);
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    throw new ClassificationError('Diagnosis model request failed');
  }

  let model: Diagnosis;
  try {
    model = await extractJson(reply, validateDiagnosis, async (repairPrompt) =>
      llm.chat(
        'nano',
        redactExternalMessages([
          ...messages,
          { role: 'assistant' as const, content: reply.text },
          { role: 'user' as const, content: repairPrompt },
        ]),
        options,
      ),
    );
  } catch (error) {
    if (error instanceof Error && error.cause instanceof BudgetExceededError) throw error.cause;
    if (error instanceof BudgetExceededError) throw error;
    throw new ClassificationError('Diagnosis model returned an invalid response');
  }
  const classAgrees = mechanical.class === model.class;
  const commandAgrees = mechanical.failingCmd === model.failingCmd;
  const primaryLines = boundedLog.split('\n').map(githubLogPayload);
  let nextLine = 0;
  const excerptLines = model.errorExcerpt.split('\n').map(githubLogPayload).filter(Boolean);
  const excerptGrounded = excerptLines.length > 0 && excerptLines.every(line => {
    const found = primaryLines.findIndex((primary, index) => index >= nextLine && primary.includes(line));
    nextLine = found + 1;
    return found >= 0;
  });
  const classGrounded = classAgrees || FAILURE_TAXONOMY[model.class].signatures
    .some((signature) => signature.test(model.errorExcerpt));
  const modelGrounded = commandAgrees && excerptGrounded && classGrounded;
  const agrees = classAgrees && modelGrounded;
  return {
    ...model,
    class: !modelGrounded || (model.class === 'dep-upstream-breaking' && hasLocalRelativeModuleFailure(boundedLog))
      ? mechanical.class : model.class,
    errorExcerpt: modelGrounded ? model.errorExcerpt : mechanical.errorExcerpt,
    confidence: agrees ? model.confidence : Math.min(model.confidence, 0.49),
    failingCmd: mechanical.failingCmd,
    signals: Array.from(
      new Set([
        ...model.signals,
        ...mechanical.signals,
        ...(classAgrees ? [] : [`llm:${model.class}`]),
        ...(commandAgrees ? [] : ['llm-command-mismatch']),
        ...(excerptGrounded ? [] : ['llm-excerpt-ungrounded']),
        ...(classGrounded ? [] : ['llm-class-ungrounded']),
      ]),
    ),
  };
}
