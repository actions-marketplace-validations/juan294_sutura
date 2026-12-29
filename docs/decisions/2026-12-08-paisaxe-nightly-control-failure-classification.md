# Paisaxe nightly: control-only failures no longer block

Date: 2026-12-08. Status: decided by the owner; committed and merged to local Paisaxe `develop` as `6ea7bbfc`; not pushed (Paisaxe push freeze and the Sutura publication lockdown). No hosted effect until a Paisaxe release reaches `main`.

## Request

The Archy session (archy-ef) reported that Paisaxe `CI nightly` has failed every night since 2026-11-13 with the same admission verdict: `blocked: previous full suite failed; changed/fixed commit or specifically authorized bounded retry required`. It asked three questions: should an unclassified protected-control acquisition failure count as a failed suite, should a repeated block on an unchanged source report as a failure every night, and do the launcher and control-loader pin notices need a Sutura-coordinated update.

## Evidence

All VERIFIED on 2026-12-08 with `gh run view` logs and Paisaxe source at `main` `3edaa17` (the nightly definition) unless marked otherwise.

- Run [43356544464](https://github.com/juan294/paisaxe/actions/runs/43356544464) (2026-11-13), source `develop` `91f24915`: every application job succeeded. Only `Cadence measurement` and `Nightly disposition` failed. The measurement log ends with `Protected control acquisition failed (unclassified); no retry or publication`.
- The `launcher change` and `control loader change` lines in the admission and measurement logs are the echoed script body (ANSI cyan command echo), not executed branches. `scripts/ci-cadence-control-launch.mjs` at `3edaa17` hashes to the reviewed pin `68603b37…`, and both steps went on to run the loader. `digest-mismatch: error` is the `download-artifact` input setting; the artifact digest matched. No pin update was needed.
- `unclassified` means `controlMain('measure')` threw an error outside the loader's fixed vocabulary (`CONTROL_REASONS`). The loader discards the message, so the real cause of the measurement failure is not visible.
- The failure receipt took the whole run conclusion (`scripts/ci-cadence-github.mjs`, `failureEvidence`: `conclusion = run.conclusion`). `chooseNightly` in shared `scripts/ci-cadence.mjs` then blocked every later nightly on the unchanged source. With `develop` frozen, the block could not clear.
- Since 2026-10-01 the Paisaxe `Cadence measurement` job ran once (2026-11-13) and failed. INFERRED: a bounded retry would most likely fail the same way.
- Latest blocked run on the same verdict: [47975989373](https://github.com/juan294/paisaxe/actions/runs/47975989373) (2026-12-08). Downstream jobs are skipped, so the cost is the admission job and one failure email each night.

## Decision

1. A failed run in which every application job succeeded, and whose only failed jobs are the protected measurement job (plus `Nightly disposition`), is a control failure, not a suite failure. It must not block later nightlies. Any failed, missing or malformed application job, or any other failed job, keeps the blocking suite failure.
2. The control loader names the imported control modules' own constant error messages instead of `unclassified`. Raw error text stays hidden, because it can carry stderr, paths or tokens.
3. The pin notices need no update.
4. A repeated block on an unchanged source stays red for now. A neutral repeat would change `scripts/ci-cadence.mjs`, which is identical in 9 repositories (Archy, Chapa, Cirujano, Clarity, Coach, Kalpha, Paisaxe, Portfolio, Spoken Letter). It needs its own cross-project plan.

The fix lives in Paisaxe, not Sutura: the native adapter files are Paisaxe-owned, and Sutura holds only the routing v2 modules. The owner approved the Paisaxe worktree change, a local merge to `develop`, worktree removal, and no push.

## Implementation

Paisaxe commit `6ea7bbfc` (fast-forward on local `develop`, now 12 commits ahead of `origin/develop` `91f24915`), 7 files:

- `scripts/ci-cadence-github.mjs`: new `controlOnlyFailure`. A qualifying run is recorded as `native-failure-evidence` with `conclusion: 'control_failure'`, `nativeConclusion: 'failure'` and `controlFailure.jobs`. It is neither a success nor a blocking failure, so `chooseNightly` takes the full fallback (`no valid matching full-suite success`).
- `scripts/ci-cadence-control-launch.mjs`: new frozen `CONTROL_MODULE_REASONS` (the four constant `Error` messages in `ci-cadence-control.mjs`, `ci-cadence-producer.mjs` and `ci-cadence-native.mjs`). Those report as `Protected control execution failed (<reason>)`. The reader pin in `PINS` is updated.
- Reviewed pins regenerated with `node scripts/ci-cadence-native-workflows.mjs`: loader hash `e1317ce6…` in `ci-nightly.yml` (2 places) and `ci-cadence-finalize.yml`, and the `ci-nightly.yml` blob pin in `.github/ci-cadence-native.json`.
- Tests written first (red confirmed): 5 reader cases (the 2026-11-13 pattern plus 4 cases that must still block) and 2 loader vocabulary cases.

## Verification

Run locally in the Paisaxe worktree on 2026-12-08:

- `npm run test:ci-cadence`: 1165 passed, 0 failed.
- `npm run check:ci-cadence` and `node scripts/ci-cadence-native-workflows.mjs --check`: exit 0.
- `npm run lint:scripts` and `npm run typecheck:scripts`: exit 0.
- Pre-commit hook: full typecheck, lint, Vitest (603 files passed, 23 skipped; 11379 tests passed, 1057 skipped) and Knip passed.

No hosted run has used this code.

## Consequences

- The nightly email continues until a Paisaxe release carries `6ea7bbfc` to `main`. That release needs the owner's authorization after the push freeze lifts.
- After release, each nightly runs the full suite (full fallback) until the measurement error is fixed, so the nightly cost rises from the admission-only block to a full run. The first such run should name the measurement module's error, which is the input for that fix.
- The 2026-11-21 Sutura handoff (`docs/agents/2026-11-21-fleet-daily-failures-handoff.md`, local and gitignored) had the same pin misread. It now carries a dated correction. The Archy session withdrew its pin claim; per that session, Archy memory and reports never recorded it.
