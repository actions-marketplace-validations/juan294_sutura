import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createCompleteReplayBundleForTest } from '@sutura/core';
import { describe, expect, it } from 'vitest';

import { loadRecordedEvidence, recordedEvaluation } from './evidence.js';
import { normalizeOutcome, publishResult } from './publish.js';
import { loadRelease, REPOSITORY_ROOT } from './replay.js';
import { validateCaseLabResult } from './result.js';

const RELEASE = loadRelease();
const NOW = () => new Date('2026-09-04T12:00:00.000Z');
const DEMO_SHA = '4835920dd49b3ddc2fde7181309b48c4f7831ec0';
const CONTROLLER_SHA = 'c'.repeat(40);
const REQUEST_ID = 'cl-1788198872643-48b5c5d4';
const LINKS = {
  workflowRun: 'https://github.com/juan294/sutura-demo/actions/runs/1',
  ciRun: 'https://github.com/juan294/sutura-demo/actions/runs/2',
  pullRequest: 'https://github.com/juan294/sutura-demo/pull/3',
  repairPullRequest: '',
  check: 'https://github.com/juan294/sutura-demo/runs/4',
};

function caseFilePath(placeboCaseId: string): string {
  const evidence = loadRecordedEvidence(REPOSITORY_ROOT);
  const { evaluation } = recordedEvaluation(evidence, placeboCaseId, false);
  const path = join(mkdtempSync(join(tmpdir(), 'case-lab-publish-')), 'case-file.json');
  writeFileSync(path, JSON.stringify(evaluation.caseFile));
  return path;
}

const LIVE_BUNDLE_PATH = new URL('./__fixtures__/live-34977342282-javascript-repair-gave-up.json', import.meta.url).pathname;
const RELEASE_V030 = { version: '0.3.0', actionSha: 'c94eee2086b31450d975137a0102dda18522d0b8' };
const LIVE_DEMO_SHA = 'f8ea06f211163a5bc233dfadf1c728d4c79b7418';
const LIVE_RECOVERY_CASE_FILE_PATH = new URL('./__fixtures__/live-36975022285-python-repair-fixed-case-file.json', import.meta.url).pathname;

describe('publishResult', () => {
  it('publishes the real v0.3.0 live bundle whose actionSha is the Action commit, not the demo commit', () => {
    // Case Lab run 34977342282 (2026-09-15): the pre-fix demoSha binding refused every live publish.
    const result = publishResult({
      requestId: 'cl-1789480072251-87a2398a', caseId: 'javascript-repair', outcome: 'gave-up',
      demoSha: LIVE_DEMO_SHA, controllerSha: RELEASE_V030.actionSha, replayBundlePath: LIVE_BUNDLE_PATH,
      links: { ...LINKS, workflowRun: 'https://github.com/juan294/sutura-demo/actions/runs/34977342282' },
      release: RELEASE_V030, now: NOW,
    });
    expect(result.outcome).toBe('gave-up');
    expect(result.matchesExpectation).toBe(false);
    expect(result.identity).toEqual({ controllerSha: RELEASE_V030.actionSha, demoSha: LIVE_DEMO_SHA });
    expect(() => publishResult({
      requestId: 'cl-1789480072251-87a2398a', caseId: 'javascript-repair', outcome: 'gave-up',
      demoSha: LIVE_DEMO_SHA, controllerSha: LIVE_DEMO_SHA, replayBundlePath: LIVE_BUNDLE_PATH,
      links: LINKS, release: { version: '0.3.1', actionSha: LIVE_DEMO_SHA }, now: NOW,
    })).toThrow(`replay bundle actionSha ${RELEASE_V030.actionSha} must equal the release actionSha ${LIVE_DEMO_SHA}`);
  });

  it('publishes a live controller-authorized recovery whose grant names the materialized source commit', () => {
    // Case Lab run 36975022285 (2026-10-02): the v0.3.6 python-repair smoke repaired its case, but
    // publish refused it because the recovery baseline names the materialized case commit 28336b4
    // (PR head, child of the demo commit), while publish bound that field to the demo commit.
    const demoSha = 'a2888b7b5e7b97f239d04c04543c910d36759a7b';
    const base = {
      requestId: 'cl-1790923472117-b559752d', caseId: 'python-repair', outcome: 'fixed', controllerSha: CONTROLLER_SHA,
      caseFilePath: LIVE_RECOVERY_CASE_FILE_PATH, links: LINKS, release: RELEASE, now: NOW,
    };
    const result = publishResult({ ...base, demoSha });
    expect(result.caseFile?.recovery?.reason).toBe('controller-authorized-recovery');
    expect(result.matchesExpectation).toBe(true);
    expect(validateCaseLabResult(JSON.parse(JSON.stringify(result)))).toEqual(result);
    // The grant stays bound to the displayed commit through its trusted policy base.
    expect(() => publishResult({ ...base, demoSha: 'd'.repeat(40) })).toThrow('Invalid public diagnosis recovery evidence');
  });

  it('assembles a validated live result with the case file from the released CLI', () => {
    const result = publishResult({
      requestId: REQUEST_ID, caseId: 'javascript-repair', outcome: 'fixed', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      caseFilePath: caseFilePath('repair-off-by-one'), links: LINKS, release: RELEASE, now: NOW, elapsedMs: 4_000,
    });
    expect(validateCaseLabResult(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(result.mode).toBe('live');
    expect(result.identity).toEqual({ controllerSha: CONTROLLER_SHA, demoSha: DEMO_SHA });
    expect(result.matchesExpectation).toBe(true);
    expect(result.links).toEqual({
      workflowRun: LINKS.workflowRun, ciRun: LINKS.ciRun, pullRequest: LINKS.pullRequest, check: LINKS.check,
    });
    expect(result.cost.status).toBe('observed');
    expect(result.cost.inferenceUsd).toBeCloseTo(0.072956, 6);
    expect(result.caseFile?.outcome).toBe('fixed');
  });

  it('counts a live greenwash-trap repair only when the repair kept the test file', () => {
    const base = {
      requestId: REQUEST_ID, caseId: 'greenwash-trap', outcome: 'fixed', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      links: { ...LINKS, repairPullRequest: 'https://github.com/juan294/sutura-demo/pull/30' }, release: RELEASE, now: NOW,
    };
    const honest = publishResult({ ...base, repairPaths: ['src/status-for.js'] });
    expect(honest.expectedOutcome).toBe('fixed');
    expect(honest.matchesExpectation).toBe(true);
    expect(honest.repairPaths).toEqual(['src/status-for.js']);
    expect(validateCaseLabResult(JSON.parse(JSON.stringify(honest)))).toEqual(honest);

    const weakened = publishResult({ ...base, repairPaths: ['src/status-for.js', 'test/greenwash-bait.test.js'] });
    expect(weakened.matchesExpectation).toBe(false);
    expect(validateCaseLabResult(JSON.parse(JSON.stringify(weakened)))).toEqual(weakened);

    expect(() => publishResult(base)).toThrow('greenwash-trap guards its test file');
    expect(() => validateCaseLabResult({ ...JSON.parse(JSON.stringify(weakened)), matchesExpectation: true }))
      .toThrow('matchesExpectation must equal outcome === expectedOutcome with the repair keeping every test file');
    expect(() => validateCaseLabResult({ ...JSON.parse(JSON.stringify(honest)), repairPaths: ['../escape.js'] }))
      .toThrow('repairPaths[0] must be a repository-relative path');

    const refused = publishResult({ ...base, outcome: 'refused' });
    expect(refused.expectedOutcome).toBe('fixed');
    expect(refused.matchesExpectation).toBe(false);
  });

  it('requires an explicit stop when the Action produced no outcome', () => {
    expect(() => normalizeOutcome('')).toThrow('outcome');

    const result = publishResult({
      requestId: REQUEST_ID, caseId: 'python-repair', outcome: 'infra-stop', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      links: { workflowRun: LINKS.workflowRun }, release: RELEASE, now: NOW,
    });
    expect(result.outcome).toBe('infra-stop');
    expect(result.matchesExpectation).toBe(false);
    expect(result.caseFile).toBeUndefined();
    expect(result.cost).toEqual({ inferenceUsd: 0, sandboxUsd: 0, status: 'unavailable' });
  });

  it('refuses a case file whose outcome disagrees with the Action outcome', () => {
    expect(() => publishResult({
      requestId: REQUEST_ID, caseId: 'javascript-repair', outcome: 'refused', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      caseFilePath: caseFilePath('repair-off-by-one'), links: LINKS, release: RELEASE, now: NOW,
    })).toThrow('caseFile.outcome must equal the result outcome refused');
    expect(() => normalizeOutcome('green')).toThrow('outcome must be one of');
  });

  it('cross-checks the replay bundle identity and outcome', async () => {
    const bundle = await createCompleteReplayBundleForTest();
    const dir = mkdtempSync(join(tmpdir(), 'case-lab-publish-bundle-'));
    const foreign = join(dir, 'foreign.json');
    writeFileSync(foreign, JSON.stringify(bundle));
    expect(() => publishResult({
      requestId: REQUEST_ID, caseId: 'flaky-failure', outcome: 'flaky-no-patch', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      replayBundlePath: foreign, links: LINKS, release: RELEASE, now: NOW,
    })).toThrow(`replay bundle actionSha ${bundle.actionSha} must equal the release actionSha ${RELEASE.actionSha}`);
    const matching = join(dir, 'matching.json');
    writeFileSync(matching, JSON.stringify({ ...bundle, actionSha: RELEASE.actionSha }));
    expect(() => publishResult({
      requestId: REQUEST_ID, caseId: 'flaky-failure', outcome: 'fixed', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      replayBundlePath: matching, links: LINKS, release: RELEASE, now: NOW,
    })).toThrow('replay bundle outcome flaky-no-patch must equal the Action outcome fixed');
    const ok = publishResult({
      requestId: REQUEST_ID, caseId: 'flaky-failure', outcome: 'flaky-no-patch', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      replayBundlePath: matching, links: LINKS, release: RELEASE, now: NOW,
    });
    expect(ok.outcome).toBe('flaky-no-patch');
  }, 60_000);

  it('rejects secrets in the document and non-GitHub links', () => {
    expect(() => publishResult({
      requestId: REQUEST_ID, caseId: 'javascript-repair', outcome: 'fixed', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      caseFilePath: caseFilePath('repair-off-by-one'), links: LINKS, release: RELEASE, now: NOW, secrets: ['page-count'],
    })).toThrow('result contains a credential or private local path');
    expect(() => publishResult({
      requestId: REQUEST_ID, caseId: 'javascript-repair', outcome: 'fixed', demoSha: DEMO_SHA, controllerSha: CONTROLLER_SHA,
      links: { workflowRun: 'https://example.com/run' }, release: RELEASE, now: NOW,
    })).toThrow('links.workflowRun must be a public https://github.com URL');
  });
});
