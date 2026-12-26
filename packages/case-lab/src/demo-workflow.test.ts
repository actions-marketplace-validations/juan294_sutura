import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CASE_LAB_CASES, CASE_LAB_CASE_IDS } from './cases.js';

const WORKFLOW = readFileSync(resolve(import.meta.dirname, '../demo/case-lab.yml'), 'utf8');
const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../..');
const CORPUS_LINK_STEP = 'Expose the Placebo corpus where the matrix materializer expects it';
const MATERIALIZER = readFileSync(resolve(import.meta.dirname, '../demo/materialize-case-lab-case.mjs'), 'utf8');

function stepBlocks(text: string): Array<{ name: string; body: string }> {
  const parts = text.split(/\n {6}- (?=name:|uses:)/u).slice(1);
  return parts.map((part) => {
    const name = /^name:\s*(.+)$/mu.exec(part)?.[1] ?? part.split('\n')[0] ?? '';
    return { name: name.trim(), body: part };
  });
}

describe('demo case-lab.yml contract', () => {
  const steps = stepBlocks(WORKFLOW);

  it('accepts exactly two inputs: a choice of the five cases and a bounded request id', () => {
    const inputs = /inputs:\n([\s\S]*?)\n\npermissions:/u.exec(WORKFLOW)?.[1] ?? '';
    expect(inputs.match(/^ {6}[a-z-]+:$/gmu)).toEqual(['      case-id:', '      request-id:']);
    const options = [...inputs.matchAll(/^ {10}- ([a-z-]+)$/gmu)].map((match) => match[1]);
    expect(options).toEqual([...CASE_LAB_CASE_IDS]);
    expect(inputs).toContain('type: choice');
    expect(WORKFLOW).toContain('[[ "$REQUEST_ID" =~ ^cl-[0-9]{13}-[a-f0-9]{8}$ ]]');
    expect(WORKFLOW).toContain('javascript-repair|python-repair|flaky-failure|greenwash-trap|upstream-incident) ;;');
  });

  it('narrows the monitor token to reads and never grants id-token', () => {
    const permissions = /permissions:\n([\s\S]*?)\n\n/u.exec(WORKFLOW)?.[1] ?? '';
    expect(permissions.split('\n').map((line) => line.trim()).sort()).toEqual([
      'actions: write', 'checks: write', 'contents: write', 'pull-requests: write',
    ]);
    expect(WORKFLOW).not.toContain('id-token');
    expect(WORKFLOW.match(/permissions:/gu)).toHaveLength(2);
    const monitor = WORKFLOW.split('\n  monitor:\n')[1]?.split('    steps:')[0] ?? '';
    expect(monitor).toContain('contents: read');
    expect(monitor).not.toContain(': write');
  });

  it('elects a real workflow_run producer without occupying its concurrency group', () => {
    expect(WORKFLOW).toContain('workflows: [CI, Matrix fixture CI]');
    expect(WORKFLOW).toContain("branches: ['case-lab/**']");
    expect(WORKFLOW).toContain("format('Case Lab monitor {0}', github.event.workflow_run.id)");
    expect(WORKFLOW).toContain("github.event_name == 'workflow_run' && 'case-lab-monitor' || 'case-lab'");
    expect(WORKFLOW).toContain('cancel-in-progress: false');
    expect(WORKFLOW).toContain('timeout-minutes: 45');
    const [controller, monitor] = WORKFLOW.split('\n  monitor:\n');
    expect(controller).toContain('live-controller.js elect');
    expect(controller).not.toContain('uses: juan294/sutura/packages/action@');
    expect(monitor).toContain("github.event.workflow_run.event == 'workflow_dispatch'");
    expect(monitor).toContain('github.event.workflow_run.run_attempt == 1');
    expect(monitor).toContain('live-controller.js admit');
    expect(monitor!.indexOf('live-controller.js admit')).toBeLessThan(monitor!.indexOf('uses: actions/create-github-app-token@'));
    expect(monitor).toContain('case-lab-terminal-');
    expect(monitor).not.toContain('GITHUB_EVENT_NAME:');
  });

  it('gates on the repository variable and the daily cap before any checkout', () => {
    const names = steps.map((step) => step.name);
    expect(names[0]).toBe('Gate on the emergency switch');
    expect(names[1]).toBe('Validate bounded dispatch input');
    expect(names[2]).toBe('Enforce the daily run cap');
    expect(names[3]).toBe('Check out the trusted demo default branch');
    expect(steps[0]?.body).toContain('if [ "$CASE_LAB_ENABLED" != "true" ]');
    expect(steps[0]?.body).toContain('exit 1');
    expect(steps[2]?.body).toContain('event=workflow_dispatch');
    expect(steps[2]?.body).toContain('total_count');
    expect(WORKFLOW).toContain("CASE_LAB_DAILY_RUN_CAP: '24'");
  });

  it('charges waits to the shared deadline, preserves time to finish and stops nested commands', () => {
    const script = steps[0]!.body.split("<<'SUTURA_LIMIT'\n")[1]!.split('\n          SUTURA_LIMIT')[0]!;
    const run = (now: number, offset: number, max: number, command = ['node', 'collect']) => {
      const stub = command[0] === 'node' ? 'timeout() { echo "$*"; }\n' : '';
      const root = mkdtempSync(join(tmpdir(), 'sutura-deadline-'));
      const summary = join(root, 'summary');
      try {
        writeFileSync(summary, '');
        const { status, stdout } = spawnSync('bash', ['-c', 'date() { echo ' + now + '; }\n' + stub + script, 'bash', String(offset), String(max), ...command],
          { encoding: 'utf8', env: { PATH: process.env.PATH, CONTROLLER_DEADLINE: '1000', GITHUB_STEP_SUMMARY: summary, GITHUB_ACTION: 'collector' } });
        return { status, stdout, summary: readFileSync(summary, 'utf8') };
      } finally { rmSync(root, { force: true, recursive: true }); }
    };
    expect(run(990, 0, 240).stdout).toContain('-k 5s 10s node collect');
    expect(run(700, 120, 300).stdout).toContain('-k 5s 300s node collect');
    expect(run(1010, 120, 300).stdout).toContain('-k 5s 110s node collect');
    const late = run(1000, 0, 240);
    expect(late.status).toBe(124);
    expect(late.summary).toContain('deadline');
    expect(late.stdout).not.toContain('node collect');
    const child = "trap 'echo gh-terminated' TERM; sleep 3";
    const stopped = run(999, 0, 240, [process.execPath, '-e',
      `require('node:child_process').execFileSync('bash',['-c',${JSON.stringify(child)}],{stdio:'inherit'})`]);
    expect(stopped.status).toBe(124);
    expect(stopped.stdout).toContain('gh-terminated');
    expect(stopped.summary).toContain('deadline');
    for (const [step, budget] of [['monitor-run', '0 2280'], ['collect', '0 240'], ['native-ci', '120 300'],
      ['case-file', '200 60'], ['proof', '240 120'], ['publish', '270 120']] as const) {
      expect(steps.find(s => s.body.includes('id: ' + step + '\n'))?.body).toContain('case-lab-limit" ' + budget + ' ');
    }
    expect(steps.find(s => s.body.includes('id: upload'))?.body).toContain('timeout-minutes: 1');
  });

  it('checks out with persist-credentials false and pins the Action and the controller by exact commit', () => {
    expect(WORKFLOW.match(/persist-credentials: false/gu)).toHaveLength(3);
    expect(WORKFLOW).toContain('ref: ${{ github.sha }}');
    expect(WORKFLOW).toContain('ref: ${{ env.SUTURA_CONTROLLER_SHA }}');
    expect(WORKFLOW).toContain('test "$(git -C .sutura rev-parse HEAD)" = "$SUTURA_CONTROLLER_SHA"');
    const uses = [...WORKFLOW.matchAll(/uses: juan294\/sutura\/packages\/action@([a-f0-9]{40})/gu)];
    expect(uses).toHaveLength(1);
    expect(WORKFLOW).toContain(`SUTURA_ACTION_SHA: ${uses[0]?.[1]}`);
  });

  it('counts this dispatch exactly once and fails closed on incomplete daily accounting', () => {
    const script = steps[2]!.body.split('run: |\n')[1]!;
    const run = (count: number, total = count, current = 1, missing = false) => {
      const rows = Array.from({ length: count }, (_, n) => ({ id: n + 1, event: 'workflow_dispatch' }));
      const command = 'timeout() { shift; "$@"; }\ngh() { [[ "$2" == *event=workflow_dispatch* ]] || exit 1; printf "%s" "$RESPONSE"; }\n' + script;
      return execFileSync('bash', ['-e', '-c', command], { stdio: 'pipe', env: {
        PATH: process.env.PATH, GITHUB_RUN_ID: String(current), CASE_LAB_DAILY_RUN_CAP: '24',
        RESPONSE: missing ? '' : JSON.stringify({ total_count: total, workflow_runs: rows }),
      } });
    };
    expect(() => run(24)).not.toThrow();
    expect(() => run(25)).toThrow();
    expect(() => run(3, 4)).toThrow();
    expect(() => run(3, 3, 4)).toThrow();
    expect(() => run(0, 0, 1, true)).toThrow();
  });

  it('passes provider secrets only to the Action step and the publish step that scrubs them', () => {
    const secretSteps = steps.filter((step) => /secrets\.(?:NEBIUS_API_KEY|TAVILY_API_KEY|CONTREE_TOKEN)/u.test(step.body)).map((step) => step.name);
    expect(secretSteps).toEqual(['Publish the public-safe result document', 'Run Sutura at the exact release']);
    const publish = steps.find((step) => step.name === 'Publish the public-safe result document');
    expect(publish?.body).toContain('publish-result');
    expect(publish?.body).toContain('--live-proof "$RUNNER_TEMP"');
    expect(publish?.body).toContain('steps.collect.outputs.outcome');
    expect(steps.find(step => step.body.includes('id: case-file'))?.body).not.toContain('continue-on-error');
    expect(WORKFLOW).toContain("capture-replay: 'true'");
    expect(WORKFLOW).toContain('continue-on-error: true');
  });

  it('publishes to the results branch without overwriting and uploads the artifact', () => {
    expect(WORKFLOW).toContain('RESULTS_BRANCH: case-lab-results');
    expect(WORKFLOW).toContain('live-controller.js preflight');
    expect(WORKFLOW).toContain('live-controller.js commit');
    expect(WORKFLOW).toContain('live-evidence.js collect');
    expect(WORKFLOW).toContain('live-controller.js finish');
    expect(WORKFLOW).toContain('name: sutura-case-lab-${{ inputs.request-id }}');
    expect(WORKFLOW).toContain('if-no-files-found: error');
  });

  it('links the Placebo corpus where the demo matrix materializer reads it, before materializing', () => {
    const names = steps.map((step) => step.name);
    expect(names).toContain(CORPUS_LINK_STEP);
    expect(names.indexOf(CORPUS_LINK_STEP))
      .toBeGreaterThan(names.indexOf('Check out the Case Lab tooling at the exact controller commit'));
    expect(names.indexOf(CORPUS_LINK_STEP)).toBeLessThan(names.indexOf('Materialize the selected case'));
  });

  it('resolves every matrix fixture at the exact path the live python-repair run failed to read', () => {
    // The first live python-repair dispatch (cl-1790859715678-f35cc333, release 0.3.5) failed with
    //   ENOENT lstat <workspace>/.sutura-action/packages/placebo/corpus/python-repair-missing-await/metadata.json
    // because the tooling is checked out at .sutura while the demo materializer reads .sutura-action.
    const step = steps.find((candidate) => candidate.name === CORPUS_LINK_STEP);
    expect(step).toBeDefined();
    const script = (step?.body.split('run: |\n')[1] ?? '').split('\n').map((line) => line.replace(/^ {10}/u, '')).join('\n');
    const workspace = mkdtempSync(join(tmpdir(), 'case-lab-corpus-link-'));
    try {
      symlinkSync(REPOSITORY_ROOT, join(workspace, '.sutura'));
      execFileSync('git', ['init', '-q'], { cwd: workspace });
      execFileSync('bash', ['-e', '-c', script], { cwd: workspace, env: { ...process.env, GITHUB_WORKSPACE: workspace } });
      // The link must stay out of the fixture commit even when the demo's .gitignore lacks it.
      execFileSync('git', ['check-ignore', '-q', '.sutura-action/packages/placebo/corpus'], { cwd: workspace });
      const matrixCases = CASE_LAB_CASES.filter((item) => item.materializer.kind === 'matrix');
      expect(matrixCases.map((item) => item.id)).toContain('python-repair');
      for (const item of matrixCases) {
        const metadata = join(workspace, '.sutura-action/packages/placebo/corpus', item.placeboCaseId, 'metadata.json');
        expect(lstatSync(metadata).isFile(), metadata).toBe(true);
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30_000);

  it.each([
    // Run 45111714406 (cl-1795407899224-f5808d4e, 2026-11-23): GitHub answered 404 for the CI run it had
    // just created, so the watch ended early and the conclusion was still empty.
    ['404 on the first watch', ['404', 'failure'], 0],
    ['a run that is red at once', ['failure'], 0],
    ['a read that fails after the watch', ['unreadable', 'failure'], 0],
    ['a run that turns out green', ['404', 'success'], 1],
    ['a cancelled run', ['cancelled'], 1],
    ['a run that never becomes readable', ['404'], 1],
  ])('proves the dispatched CI run is red despite GitHub read lag: %s', (_name, sequence, exitCode) => {
    const step = steps.find((candidate) => candidate.name === 'Dispatch CI and prove it is red');
    const script = (step?.body.split('run: |\n')[1] ?? '').split('\n').map((line) => line.replace(/^ {10}/u, '')).join('\n');
    const workspace = mkdtempSync(join(tmpdir(), 'case-lab-run-watch-'));
    try {
      const stub = (name: string, body: string) => {
        writeFileSync(join(workspace, name), `#!/usr/bin/env bash\n${body}`);
        chmodSync(join(workspace, name), 0o755);
      };
      // Only a read may retry. The last response repeats until the deadline.
      stub('gh', `
states=(${sequence.join(' ')})
n="$(cat "$STATE" 2>/dev/null || echo 0)"
case "$1 $2" in
  'workflow run') echo 'dispatch' >> "$STATE.writes"; echo "https://github.com/owner/demo/actions/runs/41" ;;
  'run view')
    n=$((n + 1)); echo "$n" > "$STATE"
    index=$((n > \${#states[@]} ? \${#states[@]} - 1 : n - 1))
    case "\${states[$index]}" in
      404) echo '' ;;
      unreadable) echo 'HTTP 502' >&2; exit 1 ;;
      *) echo "\${states[$index]}" ;;
    esac ;;
  *) exit 64 ;;
esac
`);
      stub('sleep', 'exit 0\n');
      stub('date', 'cat "$STATE" 2>/dev/null || echo 0');
      stub('timeout', 'shift; exec "$@"');
      const output = join(workspace, 'output');
      writeFileSync(output, '');
      let status = 0;
      try {
        execFileSync('bash', ['-e', '-c', script], {
          cwd: workspace, stdio: 'pipe',
          env: {
            PATH: `${workspace}:${process.env.PATH}`, STATE: join(workspace, 'state'), GITHUB_OUTPUT: output,
            GITHUB_STEP_SUMMARY: join(workspace, 'summary'), CONTROLLER_DEADLINE: '12',
            GITHUB_REPOSITORY: 'owner/demo', CASE_ID: 'python-repair', BRANCH: 'case-lab/x', RUNTIME: 'python',
          },
        });
      } catch (error) {
        status = (error as { status: number }).status;
      }
      expect(status).toBe(exitCode);
      expect(readFileSync(join(workspace, 'state.writes'), 'utf8')).toBe('dispatch\n');
      expect(readFileSync(output, 'utf8').includes('run-id=41\n')).toBe(exitCode === 0);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30_000);

  it('stages the fixture without naming the ignored corpus link in a pathspec', () => {
    // `git add -A -- . ':(exclude).sutura-action'` exits 1 when the path is ignored, which would
    // fail the whole step under `bash -e`; the link is ignored through .git/info/exclude instead.
    const fixture = steps.find((step) => step.name === 'Push the broken branch and open the broken pull request');
    expect(fixture?.body).toContain("git add -A -- . ':(exclude).sutura'\n");
    expect(fixture?.body).not.toMatch(/exclude\)\.sutura-action/u);
    expect(fixture?.body.match(/gh pr create/gu)).toHaveLength(1);
    expect(fixture?.body).toContain('live-controller.js recover-fixture');
  });

  it('records unconfirmed writes and schedules only claim-bound cleanup after publication', () => {
    const cleanup = steps.find(step => step.name === 'Close the reported pull requests and discard their held CI runs')!;
    expect(steps.indexOf(cleanup)).toBeGreaterThan(steps.findIndex(step => step.body.includes('id: upload')));
    expect(cleanup.body).toContain("if: always() && steps.fixture.outputs.branch != ''");
    expect(cleanup.body).toContain('live-controller.js finish');
    expect(cleanup.body).toContain('steps.collect.outcome');
    expect(cleanup.body).toContain('steps.native-ci.outputs.native-status');
    expect(cleanup.body).toContain('steps.monitor-run.outcome');
    expect(cleanup.body).toContain('steps.publish.outcome');
    expect(cleanup.body).not.toMatch(/secrets\.|gh pr list|continue-on-error/u);
    expect(WORKFLOW).not.toContain('Case Lab recorded this request');
  });
});

describe('demo materializer', () => {
  it('maps the five ids onto the existing break and matrix materializers and nothing else', () => {
    for (const id of CASE_LAB_CASE_IDS) expect(MATERIALIZER).toContain(`'${id}':`);
    expect(MATERIALIZER).toContain("kind: 'break', name: 'assertion'");
    expect(MATERIALIZER).toContain("kind: 'matrix', name: 'python-repair'");
    expect(MATERIALIZER).toContain('Object.hasOwn(CASES, caseId)');
    expect(MATERIALIZER).toContain('process.exit(2)');
    expect(MATERIALIZER).not.toMatch(/exec(?:Sync)?\(/u);
  });
});

type NativeEvidence = {
  checkUrl: string; commentUrl: string;
  native: { status: string; reason?: string; runId?: number; runAttempt?: number | null; headSha?: string };
};
type NativeObserverContext = {
  api: (path: string) => Promise<unknown[]>;
  now: () => number; pause: (milliseconds: number) => Promise<void>;
  record: (evidence: NativeEvidence) => void;
  repository: string; runId: string; fixtureSha: string; caseBranch: string; fixturePrNumber: number; demoSha: string; repairPrUrl: string;
  appSlug: string; outcome: string; runtime: string;
};

function nativeObserver(): (context: NativeObserverContext) => Promise<NativeEvidence> {
  const body = /\/\/ BEGIN NATIVE OBSERVER\n([\s\S]*?)\n {10}\/\/ END NATIVE OBSERVER/u.exec(WORKFLOW)?.[1];
  if (!body) throw new Error('case-lab.yml: native observation contract missing');
  const source = body.split('\n').map(line => line.replace(/^ {10}/u, '')).join('\n');
  return new Function('Buffer', `${source}; return observeNativeRepair;`)(Buffer) as (context: NativeObserverContext) => Promise<NativeEvidence>;
}

function nativeContext(status = 'success') {
  const fixtureSha = 'a'.repeat(40), repairSha = 'b'.repeat(40);
  const marker = '<!-- sutura-run:NDE -->';
  let clock = 0;
  const records: NativeEvidence[] = [];
  const context: NativeObserverContext = {
    repository: 'owner/demo', runId: '41', fixtureSha, caseBranch: 'case-lab/request/javascript-repair',
    fixturePrNumber: 1, repairPrUrl: 'https://github.com/owner/demo/pull/9', demoSha: 'd'.repeat(40), appSlug: 'sutura-repair', outcome: 'fixed', runtime: 'node', now: () => clock,
    pause: async milliseconds => { clock += milliseconds; }, record: value => { records.push(structuredClone(value)); },
    api: async path => {
      if (path.includes('/contents/.github/workflows/ci.yml')) return [{ type: 'file', sha: 'c'.repeat(40) }];
      if (path.endsWith('/actions/workflows/ci.yml')) return [{ id: 20, path: '.github/workflows/ci.yml' }];
      if (path.includes('/check-runs')) return [{ check_runs: [
        { id: 80, external_id: 'sutura:owner/demo:workflow-run:41', head_sha: fixtureSha, app: { slug: 'unrelated' }, html_url: 'https://github.com/owner/demo/runs/80' },
        { id: 81, external_id: 'sutura:owner/demo:workflow-run:41', head_sha: fixtureSha, app: { slug: 'sutura-repair' }, html_url: 'https://github.com/owner/demo/runs/81' },
      ] }];
      if (path.includes('/comments')) return [[
        { user: { type: 'Bot', login: 'other[bot]' }, body: `${marker}\nCopied text`, html_url: 'https://github.com/owner/demo/issues/1#wrong-bot' },
        { user: { type: 'User', login: 'sutura-repair[bot]' }, body: `${marker}\nCopied text`, html_url: 'https://github.com/owner/demo/issues/1#wrong-type' },
        { user: { type: 'Bot', login: 'sutura-repair[bot]' }, body: '<!-- sutura-run:NDI -->\nOther run', html_url: 'https://github.com/owner/demo/issues/1#wrong-run' },
        { user: { type: 'Bot', login: 'sutura-repair[bot]' }, body: `${marker}\nFinal sandbox report`, html_url: 'https://github.com/owner/demo/issues/1#correct' },
      ]];
      if (path.includes('/commits/') && !path.includes('/check-runs')) return [{ parents: [{ sha: fixtureSha }] }];
      if (path.includes('/pulls?')) return [[{ number: 9, html_url: 'https://github.com/owner/demo/pull/9',
        user: { type: 'Bot', login: 'sutura-repair[bot]' }, body: `${marker}\nVerified sandbox patch`,
        head: { sha: repairSha, ref: 'sutura/fix-41', repo: { full_name: 'owner/demo' } },
        base: { ref: context.caseBranch, sha: fixtureSha } }]];
      if (path.includes('/runs?')) return [{ workflow_runs: [{ id: 91, run_attempt: 3, head_sha: repairSha, workflow_id: 20,
        repository: { full_name: 'owner/demo' }, head_repository: { full_name: 'owner/demo' },
        head_branch: 'sutura/fix-41', path: '.github/workflows/ci.yml', event: 'pull_request',
        pull_requests: [{ number: 9, head: { sha: repairSha, ref: 'sutura/fix-41' }, base: { ref: context.caseBranch, sha: fixtureSha } }],
        status: status === 'pending' ? 'in_progress' : status === 'approval_required' ? 'action_required' : 'completed',
        conclusion: status === 'failure' ? 'failure' : ['pending', 'approval_required'].includes(status) ? null : 'success',
        html_url: 'https://github.com/owner/demo/actions/runs/91' }] }];
      if (path.includes('/jobs')) return [{ jobs: status === 'empty-jobs' ? [] : [
        { id: 101, name: 'test', status: 'completed', conclusion: status === 'skipped-job' ? 'skipped' : 'success',
          steps: [
            { name: 'Validate committed case identity', conclusion: status === 'python' ? 'success' : 'skipped' },
            { name: 'Run pnpm run test', conclusion: ['python', 'skipped-test'].includes(status) ? 'skipped' : 'success' },
            { name: 'Run Python fixture', conclusion: status === 'python' ? 'success' : 'skipped' },
          ] },
      ] }];
      throw new Error(`Unexpected GitHub read ${path}`);
    },
  };
  return { context, records, repairSha };
}

describe('Case Lab native repair admission', () => {
  const steps = stepBlocks(WORKFLOW);
  it('uses an immutable repository-scoped App token only for repair publication', () => {
    const token = steps.find(step => step.name === 'Create the repository-scoped repair token');
    expect(token?.body).toContain('actions/create-github-app-token@bcd2ba49218906704ab6c1aa796996da409d3eb1');
    expect(token?.body).toContain('permission-actions: read');
    expect(token?.body).toContain('permission-checks: write');
    expect(token?.body).toContain('permission-contents: write');
    expect(token?.body).toContain('permission-pull-requests: write');
    expect(token?.body).not.toMatch(/permission-workflows|skip-token-revoke|owner:|repositories:/u);
    const repair = steps.find(step => step.name === 'Run Sutura at the exact release');
    expect(repair?.body).toContain('github-token: ${{ steps.repair-app-token.outputs.token }}');
    expect(WORKFLOW.match(/steps\.repair-app-token\.outputs\.token/gu)).toHaveLength(1);
    for (const name of ['Push the broken branch and open the broken pull request', 'Dispatch CI and prove it is red']) {
      expect(steps.find(step => step.name === name)?.body).toContain('GH_TOKEN: ${{ github.token }}');
    }
    expect(steps.findIndex(step => step.name === 'Observe native repair CI and authenticated evidence'))
      .toBeLessThan(steps.findIndex(step => step.name === 'Publish the public-safe result document'));
    expect(WORKFLOW).toContain('case-lab-limit" 120 300 node --input-type=module');
    expect(WORKFLOW).toContain('GITHUB_STEP_SUMMARY');
    expect(WORKFLOW).toContain('end-to-end verification remains unmet');
    expect(WORKFLOW).toContain('name: sutura-native-ci-${{ steps.failed-ci.outputs.run-id }}');
  });

  it('retains only expected App/source evidence and proves real jobs on the exact repair head', async () => {
    const { context, records, repairSha } = nativeContext();
    const reads: string[] = [];
    const original = context.api;
    context.api = async path => { reads.push(path); return original(path); };
    const evidence = await nativeObserver()(context);
    expect(reads).toContain('repos/owner/demo/actions/runs/91/attempts/3/jobs?per_page=100');
    expect(evidence.checkUrl).toBe('https://github.com/owner/demo/runs/81');
    expect(evidence.commentUrl).toBe('https://github.com/owner/demo/issues/1#correct');
    expect(evidence.native.status).toBe('success');
    expect(evidence.native.headSha).toBe(repairSha);
    expect(evidence.native.runId).toBe(91);
    expect(evidence.native.runAttempt).toBe(3);
    expect(records.at(-1)?.native.status).toBe('success');
  });

  it.each(['failure', 'approval_required', 'pending', 'empty-jobs', 'skipped-job', 'skipped-test'])('retains %s as unverified before cleanup', async status => {
    const { context } = nativeContext(status);
    const evidence = await nativeObserver()(context);
    expect(evidence.native.status).toBe(status === 'pending' ? 'timeout' : status === 'approval_required' ? 'approval_required' : status === 'failure' ? 'failure' : 'unavailable');
    expect(evidence.native.runId).toBe(91);
  });

  it('does not replace Python fixture verification with a successful unrelated JavaScript CI', async () => {
    const { context } = nativeContext();
    context.runtime = 'python';
    const evidence = await nativeObserver()(context);
    expect(evidence.native.status).toBe('unavailable');
    expect(evidence.native.reason).toBe('native-job-proof-incomplete');
  });

  it('accepts the real Python test and rejects even a green run with a changed workflow', async () => {
    const { context, repairSha } = nativeContext('python');
    context.runtime = 'python';
    expect((await nativeObserver()(context)).native.status).toBe('success');
    const original = context.api;
    context.api = async path => path.includes('/contents/') && path.endsWith(repairSha)
      ? [{ type: 'file', sha: 'f'.repeat(40) }] : original(path);
    expect((await nativeObserver()(context)).native.status).toBe('unavailable');
  });

  it('does not use an unrelated run or missing API evidence as native success', async () => {
    const { context } = nativeContext();
    const original = context.api;
    context.api = async path => path.includes('/runs?') ? [{ workflow_runs: [{ id: 92,
      head_sha: 'c'.repeat(40), head_branch: 'sutura/fix-41', path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'success' }] }] : original(path);
    expect((await nativeObserver()(context)).native.status).toBe('timeout');
    context.api = async () => { throw new Error('API unavailable'); };
    expect((await nativeObserver()(context)).native.status).toBe('unavailable');
  });
});

describe('Case Lab native source continuity', () => {
  it('rejects a repair PR whose current head no longer has the exact failing source as parent', async () => {
    const { context } = nativeContext();
    const original = context.api;
    context.api = async path => path.includes('/commits/') && !path.includes('/check-runs')
      ? [{ parents: [{ sha: 'c'.repeat(40) }] }] : original(path);
    expect((await nativeObserver()(context)).native.status).toBe('unavailable');
  });
});


describe('native proof cannot be borrowed from another pull request', () => {
  it.each(['wrong-pr', 'wrong-base', 'missing-association', 'missing-attempt'])('refuses %s even with the same green workflow and head', async mismatch => {
    const { context } = nativeContext();
    const original = context.api;
    context.api = async path => {
      const pages = await original(path);
      if (path.includes('/runs?')) {
        const run = (pages[0] as { workflow_runs: Array<Record<string, unknown>> }).workflow_runs[0]!;
        const association = (run.pull_requests as Array<{ number: number; base: { ref: string } }>)[0]!;
        if (mismatch === 'wrong-pr') association.number = 10;
        if (mismatch === 'wrong-base') association.base.ref = 'main';
        if (mismatch === 'missing-association') run.pull_requests = [];
        if (mismatch === 'missing-attempt') delete run.run_attempt;
      }
      return pages;
    };
    expect((await nativeObserver()(context)).native.status).toBe('unavailable');
  });

  it('fails the fixed-result gate after preserving native evidence and before publication', () => {
    const steps = stepBlocks(WORKFLOW);
    const gate = steps.find(step => step.name === 'Require native CI for a fixed repair');
    expect(gate).toBeDefined();
    const index = steps.indexOf(gate!);
    expect(index).toBeGreaterThan(steps.findIndex(step => step.name === 'Preserve the native CI evidence'));
    expect(index).toBeLessThan(steps.findIndex(step => step.name === 'Publish the public-safe result document'));
    expect(index).toBeLessThan(steps.findIndex(step => step.name === 'Close the reported pull requests and discard their held CI runs'));
    const command = gate!.body.split('run: |\n')[1]!.split('\n').map(line => line.replace(/^ {10}/u, '')).join('\n');
    for (const status of ['failure', 'approval_required', 'timeout', 'unavailable', '', 'not-applicable']) {
      expect(() => execFileSync('bash', ['-e', '-c', command], {
        env: { PATH: process.env.PATH, OUTCOME: 'fixed', NATIVE_STATUS: status }, stdio: 'pipe',
      })).toThrow();
    }
    for (const [outcome, status] of [['fixed', 'success'], ['gave-up', 'not-applicable']]) {
      expect(() => execFileSync('bash', ['-e', '-c', command], {
        env: { PATH: process.env.PATH, OUTCOME: outcome, NATIVE_STATUS: status }, stdio: 'pipe',
      })).not.toThrow();
    }
  });
});
