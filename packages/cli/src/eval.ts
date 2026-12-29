import { createHash, randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import {
  link, lstat, open, readFile, rename, stat, unlink, writeFile,
} from 'node:fs/promises';

import {
  canonicalJson,
  exportAtif,
  exportJsonl,
  validateEvaluationManifest,
  type EvaluationManifest,
} from '@sutura/evaluation';

import { trimEdges } from '@sutura/core';

import type { EvalExportArguments, EvalValidateArguments } from './args.js';

export const MAX_EVALUATION_MANIFEST_BYTES = 5 * 1024 * 1024;

export interface EvaluationFileSystem {
  link: typeof link;
  lstat: typeof lstat;
  open: typeof open;
  readFile: typeof readFile;
  rename: typeof rename;
  stat: typeof stat;
  unlink: typeof unlink;
  writeFile: typeof writeFile;
}

const DEFAULT_FILE_SYSTEM: EvaluationFileSystem = {
  link, lstat, open, readFile, rename, stat, unlink, writeFile,
};

async function readManifest(path: string, fileSystem: EvaluationFileSystem): Promise<EvaluationManifest> {
  const details = await fileSystem.stat(path);
  if (!details.isFile()) throw new Error('Evaluation manifest must be a regular file');
  if (details.size > MAX_EVALUATION_MANIFEST_BYTES) {
    throw new Error(`Evaluation manifest exceeds ${MAX_EVALUATION_MANIFEST_BYTES} bytes`);
  }
  const bytes = await fileSystem.readFile(path);
  if (bytes.byteLength > MAX_EVALUATION_MANIFEST_BYTES) {
    throw new Error(`Evaluation manifest exceeds ${MAX_EVALUATION_MANIFEST_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    throw new Error('Evaluation manifest must be valid JSON', { cause: error });
  }
  return validateEvaluationManifest(parsed);
}

function safeCaseName(caseId: string): string {
  const slug = caseId.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-');
  const stem = trimEdges(slug, '-').slice(0, 40) || 'case';
  const digest = createHash('sha256').update(caseId).digest('hex').slice(0, 8);
  return `${stem}-${digest}`;
}

export function atifOutputPaths(output: string, caseIds: readonly string[]): string[] {
  if (caseIds.length === 1) return [output];
  const suffix = '.atif.json';
  const stem = output.endsWith(suffix) ? output.slice(0, -suffix.length) : output;
  return caseIds.map((caseId, index) =>
    `${stem}.${String(index + 1).padStart(3, '0')}-${safeCaseName(caseId)}${suffix}`,
  );
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

interface Output {
  path: string;
  original?: BigIntStats;
  staged?: BigIntStats;
  temporary?: string;
  backup?: string;
  published?: boolean;
}

async function preflight(files: Output[], force: boolean, fs: EvaluationFileSystem) {
  for (const file of files) {
    try {
      file.original = await fs.lstat(file.path, { bigint: true });
    } catch (error) {
      if (isMissing(error)) continue;
      throw error;
    }
    if (!force) throw new Error(`Output already exists: ${file.path}`);
    if (!file.original.isFile()) throw new Error(`Output must be a regular file: ${file.path}`);
  }
}

async function verifyFile(path: string, expected: BigIntStats | undefined, fs: EvaluationFileSystem) {
  const actual = await fs.lstat(path, { bigint: true });
  // Hard links and renames can change ctime and link count even without a writer.
  if (!expected || !actual.isFile() || actual.dev !== expected.dev || actual.ino !== expected.ino ||
      actual.size !== expected.size || actual.mtimeNs !== expected.mtimeNs) {
    throw new Error(`File changed or ownership is uncertain: ${path}`);
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function attempt(errors: Error[], path: string, action: () => Promise<void>) {
  try {
    await action();
  } catch (error) {
    errors.push(new Error(`${path}: ${reason(error)}`, { cause: error }));
  }
}

async function stage(file: Output, path: string, data: string, fs: EvaluationFileSystem) {
  const handle = await fs.open(path, 'wx');
  file.temporary = path;
  // Retain the identity of even a partial write, independent of later path changes.
  const errors: Error[] = [];
  await attempt(errors, path, () => fs.writeFile(handle, data));
  await attempt(errors, path, async () => { file.staged = await handle.stat({ bigint: true }); });
  await attempt(errors, path, () => handle.close());
  if (errors.length) throw new AggregateError(errors, errors.map(reason).join('\n'));
}

async function finish(files: Output[], rollback: boolean, fs: EvaluationFileSystem) {
  const errors: Error[] = [];
  for (const { path, temporary, backup, published, staged, original } of [...files].reverse()) {
    if (backup) {
      // Keep the backup if either name changed, including an unpublished destination.
      await attempt(errors, `${path} (backup ${backup})`, async () => {
        await verifyFile(backup, original, fs);
        await verifyFile(path, published ? staged : original, fs);
        if (rollback && published) await fs.rename(backup, path);
        else await fs.unlink(backup);
      });
    } else if (rollback && published) {
      await attempt(errors, path, async () => {
        await verifyFile(path, staged, fs);
        await fs.unlink(path);
      });
    }
    if (temporary) {
      await attempt(errors, temporary, async () => {
        await verifyFile(temporary, staged, fs);
        await fs.unlink(temporary);
      });
    }
  }
  return errors;
}

async function writeOutputs(
  paths: readonly string[],
  outputs: readonly string[],
  force: boolean,
  fs: EvaluationFileSystem,
): Promise<void> {
  const files: Output[] = paths.map(path => ({ path }));
  const replaceSingle = force && files.length === 1;
  if (!replaceSingle) await preflight(files, force, fs);
  const taskId = randomUUID();
  const recovery = 'Keep the originals and inspect the named files. Export the same manifest to a fresh output stem without --force and compare before replacement.';
  try {
    for (const [index, file] of files.entries()) {
      await stage(file, `${file.path}.sutura-eval-${taskId}-${index}.tmp`, outputs[index]!, fs);
    }
    for (const file of files) {
      if (!file.original) continue;
      const backup = `${file.path}.sutura-eval-${taskId}.bak`;
      await fs.link(file.path, backup);
      file.backup = backup;
      await verifyFile(backup, file.original, fs);
    }
    for (const file of files) {
      await verifyFile(file.temporary!, file.staged, fs);
      if (file.backup) {
        await verifyFile(file.backup, file.original, fs);
        await verifyFile(file.path, file.original, fs);
      }
      if (file.backup || replaceSingle) {
        await fs.rename(file.temporary!, file.path);
        delete file.temporary;
      } else {
        await fs.link(file.temporary!, file.path);
      }
      file.published = true;
    }
    if (files.length > 1) {
      for (const file of files) await verifyFile(file.path, file.staged, fs);
    }
  } catch (error) {
    const failures = await finish(files, true, fs);
    if (!failures.length) throw error;
    throw new AggregateError([error, ...failures],
      [`Evaluation export failed: ${reason(error)}. Recovery incomplete.`, ...failures.map(reason), recovery].join('\n'));
  }
  const failures = await finish(files, false, fs);
  if (failures.length) {
    throw new AggregateError(failures,
      ['Evaluation export succeeded but cleanup failed.', ...failures.map(reason), recovery].join('\n'));
  }
}

export async function runEvaluationCommand(
  request: EvalValidateArguments | EvalExportArguments,
  dependencies: Partial<EvaluationFileSystem> = {},
): Promise<string[]> {
  const fileSystem = { ...DEFAULT_FILE_SYSTEM, ...dependencies };
  const manifest = await readManifest(request.manifest, fileSystem);
  if (request.command === 'eval-validate') {
    return [`Valid evaluation manifest: ${manifest.evaluationId}`];
  }
  if (request.format === 'jsonl') {
    const output = exportJsonl(manifest);
    await writeOutputs([request.output], [output], request.force, fileSystem);
    return [`Exported ${manifest.cases.length} evaluation cases to ${request.output}`];
  }
  const exports = exportAtif(manifest);
  const paths = atifOutputPaths(request.output, exports.map(({ caseId }) => caseId));
  const outputs = exports.map(({ trajectory }) => `${canonicalJson(trajectory)}\n`);
  await writeOutputs(paths, outputs, request.force, fileSystem);
  return paths.map((path) => `Exported ATIF trajectory to ${path}`);
}
