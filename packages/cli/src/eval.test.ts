import { link, mkdtemp, open, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createEvaluationManifest } from '@sutura/evaluation';
import type { TraceEvent } from '@sutura/core';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli } from './cli.js';
import {
  MAX_EVALUATION_MANIFEST_BYTES,
  atifOutputPaths,
  runEvaluationCommand,
} from './eval.js';

const roots: string[] = [];

function events(runId: string, outcome: 'fixed' | 'refused'): TraceEvent[] {
  return [
    { schemaVersion: 'sutura-trace-v1', runId, sequence: 1, timestampMs: 0, type: 'run-start', stage: 'run', summary: 'start' },
    { schemaVersion: 'sutura-trace-v1', runId, sequence: 2, timestampMs: 1, type: 'run-finish', stage: 'run', outcome },
  ];
}

function fixture(extra = 0) {
  return createEvaluationManifest({
    evaluationId: 'eval-cli', suturaCommit: 'a'.repeat(40), repositoryClean: true,
    corpusName: 'placebo', corpusVersion: '0.1', corpusHash: 'b'.repeat(64),
    adapterVersion: '0.2.0', modelCatalogSnapshot: [], routingProfile: 'adaptive-default',
    budgetProfile: 'default', startedAt: '2026-08-29T00:00:00.000Z',
    completedAt: '2026-08-29T00:01:00.000Z',
    cases: [
      { caseId: 'fixed/case', outcome: 'fixed', trace: events('fixed-run', 'fixed') },
      { caseId: 'refused case', outcome: 'refused', trace: events('refused-run', 'refused') },
      ...Array.from({ length: extra }, (_, index) => ({
        caseId: `sample-${index}`, outcome: 'fixed' as const, trace: events(`run-${index}`, 'fixed'),
      })),
    ],
  });
}

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), 'sutura-eval-cli-'));
  roots.push(value);
  return value;
}

async function siblings(existing = [0, 1], extra = 0) {
  const directory = await root();
  const manifest = join(directory, 'manifest.json');
  const output = join(directory, 'trajectory.atif.json');
  const value = fixture(extra);
  const paths = atifOutputPaths(output, value.cases.map(({ caseId }) => caseId));
  await writeFile(manifest, JSON.stringify(value));
  for (const index of existing) await writeFile(paths[index]!, `original ${index}`);
  const request = { command: 'eval-export', manifest, format: 'atif', output, force: true } as const;
  const inventory = async () => (await readdir(directory)).map(name => join(directory, name)).sort();
  const contents = () => Promise.all(paths.map(path => readFile(path, 'utf8')));
  return { request, paths, inventory, contents };
}

async function failure(operation: Promise<unknown>): Promise<string> {
  try {
    await operation;
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
  throw new Error('Expected the export to fail');
}

afterEach(async () => Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))));

describe('evaluation CLI operations', () => {
  it('validates a bounded manifest and exports deterministic adjacent ATIF files', async () => {
    const directory = await root();
    const manifest = join(directory, 'manifest.json');
    const output = join(directory, 'trajectory.atif.json');
    await writeFile(manifest, JSON.stringify(fixture()));

    await expect(runEvaluationCommand({ command: 'eval-validate', manifest }))
      .resolves.toEqual(['Valid evaluation manifest: eval-cli']);
    const lines = await runEvaluationCommand({
      command: 'eval-export', manifest, format: 'atif', output, force: false,
    });
    const paths = atifOutputPaths(output, ['fixed/case', 'refused case']);
    expect(lines).toEqual(paths.map((path) => `Exported ATIF trajectory to ${path}`));
    await expect(Promise.all(paths.map(async (path) => JSON.parse(await readFile(path, 'utf8')))))
      .resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ schema_version: 'ATIF-v1.7', trajectory_id: 'fixed-run' }),
        expect.objectContaining({ schema_version: 'ATIF-v1.7', trajectory_id: 'refused-run' }),
      ]));
  });

  it('preflights every multi-case output before writing unless force is explicit', async () => {
    const directory = await root();
    const manifest = join(directory, 'manifest.json');
    const output = join(directory, 'trajectory.atif.json');
    const paths = atifOutputPaths(output, ['fixed/case', 'refused case']);
    await writeFile(manifest, JSON.stringify(fixture()));
    await writeFile(paths[1]!, 'occupied');

    await expect(runEvaluationCommand({
      command: 'eval-export', manifest, format: 'atif', output, force: false,
    })).rejects.toThrow(/already exists/u);
    await expect(readFile(paths[0]!, 'utf8')).rejects.toThrow();
    expect(await readFile(paths[1]!, 'utf8')).toBe('occupied');
  });

  it('refuses a dangling sibling link before staging any non-forced output', async () => {
    const { request, paths, inventory } = await siblings([]);
    await symlink(`${paths[1]}.missing`, paths[1]!);
    const before = await inventory();
    let opens = 0;
    const message = await failure(runEvaluationCommand({ ...request, force: false }, {
      async open(path, flags) {
        opens += 1;
        return open(path, flags);
      },
    }));
    expect(opens).toBe(0);
    expect(message).toContain(`Output already exists: ${paths[1]}`);
    expect(await inventory()).toEqual(before);
  });

  it('rolls back published outputs when a later no-clobber publication loses a race', async () => {
    const directory = await root();
    const manifest = join(directory, 'manifest.json');
    const output = join(directory, 'trajectory.atif.json');
    const paths = atifOutputPaths(output, ['fixed/case', 'refused case']);
    await writeFile(manifest, JSON.stringify(fixture()));
    let publications = 0;

    await expect(runEvaluationCommand({
      command: 'eval-export', manifest, format: 'atif', output, force: false,
    }, {
      async link(temporary, target) {
        publications += 1;
        if (publications === 2) await writeFile(target, 'racer');
        await link(temporary, target);
      },
    })).rejects.toThrow();

    await expect(readFile(paths[0]!, 'utf8')).rejects.toThrow();
    expect(await readFile(paths[1]!, 'utf8')).toBe('racer');
    expect((await readdir(directory)).filter((name) => name.includes('.sutura-eval-'))).toEqual([]);
  });

  it('rejects oversized input before output creation', async () => {
    const directory = await root();
    const manifest = join(directory, 'manifest.json');
    const output = join(directory, 'data.jsonl');
    await writeFile(manifest, 'x'.repeat(MAX_EVALUATION_MANIFEST_BYTES + 1));

    await expect(runEvaluationCommand({
      command: 'eval-export', manifest, format: 'jsonl', output, force: false,
    })).rejects.toThrow(/exceeds/u);
    await expect(readFile(output)).rejects.toThrow();
  });
});

describe('forced ATIF sibling recovery', () => {
  it('restores both originals after the second rename fails', async () => {
    const { request, inventory, contents } = await siblings();
    const before = await inventory();
    let renames = 0;
    await expect(runEvaluationCommand(request, {
      async rename(from, to) {
        if (++renames === 2) throw new Error('second rename failed');
        await rename(from, to);
      },
    })).rejects.toThrow('second rename failed');
    expect(await contents()).toEqual(['original 0', 'original 1']);
    expect(await inventory()).toEqual(before);
    expect(renames).toBe(3);
  });

  it('undoes mixed creations and replacements in reverse order, then exports deterministically', async () => {
    const { request, paths, inventory, contents } = await siblings([1, 3, 4], 3);
    const before = await inventory();
    const restored: string[] = [];
    let publishing = true;
    await expect(runEvaluationCommand(request, {
      async rename(from, to) {
        if (to === paths[4]) {
          publishing = false;
          throw new Error('last rename failed');
        }
        if (!publishing) restored.push(String(to));
        await rename(from, to);
      },
      async unlink(path) {
        if (paths.includes(String(path))) restored.push(String(path));
        await unlink(path);
      },
    })).rejects.toThrow('last rename failed');
    expect(restored).toEqual(paths.slice(0, 4).reverse());
    expect(await inventory()).toEqual(before);
    for (const index of [1, 3, 4]) expect(await readFile(paths[index]!, 'utf8')).toBe(`original ${index}`);
    const lines = paths.map(path => `Exported ATIF trajectory to ${path}`);
    expect(await runEvaluationCommand(request)).toEqual(lines);
    const first = await contents();
    expect(first.map(data => JSON.parse(data).trajectory_id))
      .toEqual(['fixed-run', 'refused-run', 'run-0', 'run-1', 'run-2']);
    expect(await runEvaluationCommand(request)).toEqual(lines);
    expect(await contents()).toEqual(first);
    expect(await inventory()).toEqual([request.manifest, ...paths].sort());
  });

  it('rejects a symbolic link through the CLI before changing any sibling', async () => {
    const { request, paths, inventory, contents } = await siblings([0]);
    await symlink(paths[0]!, paths[1]!);
    const before = await inventory();
    const stdout: string[] = [];
    const stderr: string[] = [];
    const status = await runCli([
      'eval', 'export', '--manifest', request.manifest, '--format', 'atif', '--output', request.output, '--force',
    ], { write: line => stdout.push(line), writeError: line => stderr.push(line) });
    expect(status).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr.join('')).toContain(`regular file: ${paths[1]}`);
    expect(await contents()).toEqual(['original 0', 'original 0']);
    expect(await inventory()).toEqual(before);
  });

  it.each(['temporary', 'backup'])('does not remove an unrelated %s file after an exclusive collision', async kind => {
    const { request, paths, inventory, contents } = await siblings();
    const before = await inventory();
    let collision = '';
    let created = 0;
    await expect(runEvaluationCommand(request, {
      async open(path, flags) {
        if (kind === 'temporary' && ++created === 2) {
          collision = String(path);
          await writeFile(path, 'unrelated', { flag: 'wx' });
        }
        return open(path, flags);
      },
      async link(from, to) {
        if (kind === 'backup' && from === paths[1]) {
          collision = String(to);
          await writeFile(to, 'unrelated', { flag: 'wx' });
        }
        await link(from, to);
      },
    })).rejects.toThrow(/EEXIST/u);
    expect(await contents()).toEqual(['original 0', 'original 1']);
    expect(await inventory()).toEqual([...before, collision].sort());
    expect(await readFile(collision, 'utf8')).toBe('unrelated');
  });

  it('names a partial temporary file when staging and cleanup both fail', async () => {
    const { request, inventory, contents } = await siblings();
    const before = await inventory();
    const message = await failure(runEvaluationCommand(request, {
      async writeFile(file) {
        await writeFile(file, 'partial');
        throw new Error('out of space');
      },
      async unlink() { throw new Error('cannot delete'); },
    }));
    const leftovers = (await inventory()).filter(path => !before.includes(path));
    expect(leftovers).toHaveLength(1);
    expect(await readFile(leftovers[0]!, 'utf8')).toBe('partial');
    expect(await contents()).toEqual(['original 0', 'original 1']);
    expect(message).toContain('out of space');
    expect(message).toContain('cannot delete');
    expect(message).toContain(leftovers[0]!);
  });

  it('never overwrites a file that appears at a previously absent destination', async () => {
    const { request, paths, inventory, contents } = await siblings([0]);
    await expect(runEvaluationCommand(request, {
      async link(from, to) {
        if (to === paths[1]) await writeFile(to, 'racer', { flag: 'wx' });
        await link(from, to);
      },
    })).rejects.toThrow(/EEXIST/u);
    expect(await contents()).toEqual(['original 0', 'racer']);
    expect(await inventory()).toEqual([request.manifest, ...paths].sort());
  });

  it('preserves the original backup if the next destination changes before publication', async () => {
    const { request, paths, contents } = await siblings();
    let backup = '';
    const message = await failure(runEvaluationCommand(request, {
      async link(from, to) {
        if (from === paths[1]) backup = String(to);
        await link(from, to);
      },
      async rename(from, to) {
        await rename(from, to);
        if (to === paths[0] && String(from).endsWith('.tmp')) {
          await unlink(paths[1]!);
          await writeFile(paths[1]!, 'racer');
        }
      },
    }));
    expect(await contents()).toEqual(['original 0', 'racer']);
    expect(await readFile(backup, 'utf8')).toBe('original 1');
    expect(message).toContain(paths[1]!);
    expect(message).toContain(backup);
  });

  it.each(['restore error', 'changed output', 'changed backup'])('preserves recovery evidence after %s', async fault => {
    const { request, paths, inventory, contents } = await siblings();
    let backup = '';
    const message = await failure(runEvaluationCommand(request, {
      async link(from, to) {
        if (from === paths[0]) backup = String(to);
        await link(from, to);
      },
      async rename(from, to) {
        if (to === paths[1]) {
          if (fault !== 'restore error') {
            const target = fault === 'changed output' ? paths[0]! : backup;
            await rename(target, `${target}.moved`);
            await writeFile(target, 'racer');
          }
          throw new Error('second rename failed');
        }
        if (from === backup && fault === 'restore error') throw new Error('restore denied');
        await rename(from, to);
      },
    }));
    const [first, second] = await contents();
    if (fault === 'changed output') expect(first).toBe('racer');
    else expect(JSON.parse(first!).trajectory_id).toBe('fixed-run');
    expect(second).toBe('original 1');
    expect(await readFile(backup, 'utf8')).toBe(fault === 'changed backup' ? 'racer' : 'original 0');
    expect((await inventory()).filter(path => path.includes('.sutura-eval-') && !path.endsWith('.moved')))
      .toEqual([backup]);
    expect(message).toContain('second rename failed');
    if (fault === 'restore error') expect(message).toContain('restore denied');
    expect(message).toContain(paths[0]!);
    expect(message).toContain(backup);
    expect(message).toMatch(/fresh output stem/iu);
    expect(message).toMatch(/compare/iu);
  });

  it.each([false, true])('leaves a replacement of a newly linked file intact with force=%s', async force => {
    const { request, paths, contents } = await siblings([]);
    const message = await failure(runEvaluationCommand({ ...request, force }, {
      async link(from, to) {
        if (to === paths[1]) {
          await unlink(paths[0]!);
          await writeFile(paths[0]!, 'racer 0');
          await writeFile(to, 'racer 1');
        }
        await link(from, to);
      },
    }));
    expect(await contents()).toEqual(['racer 0', 'racer 1']);
    expect(message).toContain('EEXIST');
    expect(message).toContain(paths[0]!);
  });

  it('distinguishes committed outputs from a failed backup cleanup', async () => {
    const { request, paths, inventory, contents } = await siblings();
    let backup = '';
    const message = await failure(runEvaluationCommand(request, {
      async link(from, to) {
        if (from === paths[1]) backup = String(to);
        await link(from, to);
      },
      async unlink(path) {
        if (path === backup) throw new Error('cleanup denied');
        await unlink(path);
      },
    }));
    expect((await contents()).map(data => JSON.parse(data).trajectory_id)).toEqual(['fixed-run', 'refused-run']);
    expect(await inventory()).toEqual([request.manifest, ...paths, backup].sort());
    expect(await readFile(backup, 'utf8')).toBe('original 1');
    expect(message).toMatch(/export succeeded.*cleanup failed/iu);
    expect(message).toContain('cleanup denied');
    expect(message).toContain(backup);
  });
});
