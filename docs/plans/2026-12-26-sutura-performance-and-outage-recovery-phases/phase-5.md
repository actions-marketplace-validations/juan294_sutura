# Phase 5. Assess one repository once and finish inspection

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · F6 · Requires phase 4 acceptance. No changes to repair admission, supported runtimes or remote limits.

The reported scan time includes assessment. Ten eligible jobs sharing one lock parse it once. A same-head inspection at the documented maximum still makes the final source read within 80 requests.

## First failures and owners

1. At `packages/cli/src/assess.ts:116-126` compare elapsed time at return with the report. Advance a controlled monotonic clock past 5,000 ms during job two. Today the report can still say complete. Require `complete: false`, `elapsed-limit`, elapsed time including the overrun and no misleading supported jobs. With an unchanged clock, every original job, warning and digest must survive.
2. Count reads from the Octokit transport at `packages/action/src/inspect-github.test.ts:16-47`. Ten failed logs and 64 metadata files currently need 81 calls. Require the last identity check to run at 80. Return a different attempt there and require rejection. Keep the 9/64 and 10/63 controls.
3. Own the lock branch at `packages/core/src/incidents/assess.ts:173-201` and the CLI scan at `packages/cli/src/assess.ts:48-64`. Keep `assessJobSupport` as the single-job API for `packages/action/src/inspect.ts:40`. Expose a scan-scoped variant beside it at `packages/core/src/index.ts:636-637`. Use the same inner logic. No persistent or module-level state.

```text
@ assess(root, target) -> repository report
do:
  1. start monotonic time, resolve the real target, traverse and select bounded inputs as today
  2. create one local memo for the current lock name and exact text, initially empty
  3. before each job check time, preserve identity, capability, workspace and metadata checks in order
  4. only upon reaching lock evaluation, reuse or compute the format and dependency-origin facts
  5. keep the same errors and return a fresh per-job record, check time again after each evaluation
  6. on overrun stop, discard partial job conclusions and return the normal incomplete report with next action
  7. measure elapsed time through all job work and release the memo at return
br: missing target, unsupported command, Python, conflicting locks or earlier refusal -> existing early result
fail: elapsed-limit -> report what stopped and direct the caller to rerun on a smaller selected scope
risk: synchronous work can overrun once, the five second limit is cooperative
```

Cache only facts that depend on the exact lock. Keep manifest and workspace checks per job, including their own origin checks. Retain the YAML alias and warning rejection at `packages/core/src/incidents/assess.ts:20-24`. Store a failed parse as its existing reason within this invocation. Never reuse support, clocks, input digests, snapshot completeness or target authority. Preserve the 128 jobs per workflow and 512 total bounds at `packages/core/src/incidents/workflow-assessment.ts:68-72` and `packages/cli/src/assess.ts:11`.

**Remote reads.** Extract the pure run-to-record conversion at `packages/action/src/octokit.ts:30-45`. Supply it with the already validated initial response only for the matching inspection adapter at `packages/action/src/inspect-github.ts:41-58`. Keep direct fresh final retrieval at `packages/action/src/inspect-github.ts:85-88`. Preserve fork, job, branch and attempt checks at `packages/core/src/github/adapter.ts:250-340`. Never reuse the first response in repair or publication. In `packages/cli/src/doctor.ts:163-169` read checks once per distinct repository and head SHA in one report. Reapply the external ID and App test for each failed run. Never share results across doctor invocations.

## Automated acceptance and stop

Run `pnpm --filter @sutura/core test`, `pnpm --filter sutura test`, `pnpm --filter @sutura/action test` and the common gates. Add a reproducible local measurement in new `scripts/measure-assessment.mjs`. Run `node scripts/measure-assessment.mjs` against the matching built packages at the audit base and candidate with the same host and alternating inputs.

| Workload | Required evidence |
| --- | --- |
| Source, known packaged target, 1 and 10 jobs | Use Node >=22, a manifest with `test` set to `vitest run`, pnpm v9 lock of 78,944 bytes with an empty root importer and 4,000 empty `pkgN@1.0.0` records, unique jobs running `pnpm test`. Use identical resolved contract and digests. Six alternating pairs, discard first pair. Compare call-to-resolution medians for the same job count. Require one lock parse, at least 5× at ten and at most 1.10× baseline time at one. Baseline 272.78 and 2,826.06 ms. The 8.44× model is unproved. |
| Real bundled CLI | Three fresh-process pairs per count via `node packages/cli/dist/bin.js assess "$fixture" --json` with the same generated repository. Compare the full invocation separately with the 483.52 and 3,041.45 ms controls. Require no regression at one and an improvement at ten within the common noise policy. Do not equate process and source gains. |
| Two workflows of 128 and four of 128, overflow, invalid lock and changed bytes between scans | Preserve ordering, distinct job decisions, scope and reasons when complete. Verify time includes the last job. A scan over budget must suppress partial conclusions. The 72,261 ms stress observation is a single sample. Test 513 jobs separately. |
| Unresolved installed Action, fully resolved doctor, source development invocation | Verify both CLI text and JSON (`packages/cli/src/cli.ts:152-160`), setup digest and summary (`packages/cli/src/setup.ts:101-113`), doctor readiness and exits (`packages/cli/src/doctor.ts:128-134` and `packages/cli/src/doctor.ts:180-194`). Unavailable contracts stay unknown. Remote outage retains local assessment. Ten failed runs sharing a SHA use one check read but only matching IDs count. |
| Inspection | Single-page same-head path uses `6 + failed logs + metadata files`. Test changed final SHA, attempt and workflow, fork, truncated jobs, paging, tree limit, .npmrc and an interrupted read. Incomplete evidence must never certify a repair. No extra quota or write. |

Reintroduce the per-job parse and separately reuse the initial response at the last read on disposable copies. The count and changed-source tests must fail respectively. Stop with full timing samples, normalized output comparisons and ordered transport calls. No human or hosted run is needed.
