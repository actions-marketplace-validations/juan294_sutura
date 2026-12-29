# Phase 3: major candidates and declines

Plan: [Dependency triage](../2026-12-11-deps-triage.md). Dependency: accepted Phase 2. This phase adds a separate candidate for each attempted `major` update and the `declined` outcome. It reuses the Phase 2 seal, verification, ledger and finish without changing their contracts.

## Outcome

A run on a repository with open major updates produces, in addition to the routine result, up to `maxMajorsPerRun` major runs. Each has its own worktree and branch `deps/major-<name>-<version>-<runId>` based on the integration branch, a higher budget, and a report section headed "Human review required". A major that a recorded repository decision holds is `declined` with the cited file and is not retried at that version.

## Files

| File | Change |
| --- | --- |
| `scripts/deps-triage-plan.mjs` | New. Pure planner: from an inventory and `updates.json`, select the routine set and the ordered major set. |
| `scripts/deps-triage-engine.mjs` | Add the major prompt variant and the `declined` outcome with `citedPath`. |
| `scripts/deps-triage-verify.mjs` | Add the cited-path check. |
| `scripts/deps-triage-report.mjs` | Add the majors section and the declined list. |
| `scripts/deps-triage.mjs` | `run` executes the routine run, then the planned major runs; add `--class routine|major` and `--update <key>`. |
| `scripts/deps-triage-plan.test.mjs`, extended engine, verify, report and run tests | New and changed. |
| `package.json` | Append `scripts/deps-triage-plan.test.mjs` to `test:release-contracts`. |

## Behavior

```
@ planRun(inventory, updatesState, config) -> { routine[], majors[] }
ctx: none (pure)
pre: inventory built in this run
do:
  1. validate each update: not cooling, not needs-owner, not declined at this version
  2. compute routine set: every eligible routine update
  3. compute major list: eligible majors, oldest pull request first
  4. compute majors = first maxMajorsPerRun entries
br: a pull request mixes classes -> its updates split across the sets; daily budget below a major cap -> majors = []
```

```
@ runMajor(repo, update, config) -> run
ctx: same as runRoutine, cap = budgets.majorUsd
pre: routine run for this repository finished (any terminal state)
do:
  1. create worktree and branch at origin/<integration> (not the routine branch)
  2. run engine with the major prompt for this one update
  3. validate result: candidate work, dropped, or declined with citedPath
  4. validate citedPath exists in the worktree when declined
  5. run the Phase 2 verification unchanged
br: if declined and valid -> terminal declined; no gates; worktree finished
fail: citedPath missing -> failed(incomplete), counts as a failed attempt
```

The major prompt adds three instructions to the Phase 2 prompt: read the dependency's migration notes that ship in the package or changelog files available locally after installation; check the repository's decision records and dependency policy files before starting, and return `declined` with the file path when one holds this dependency at its current major; keep the migration to what the update requires.

A major candidate is independent of the routine candidate: both start from the same base, so the owner can integrate either without the other. When both change the lockfile, the second integration needs a lockfile refresh by the owner's normal procedure; the report says so when both candidates exist.

## Work units

- **Unit 3a `[batch-eligible]`:** `deps-triage-plan.mjs` and its test.
- **Unit 3b `[batch-eligible]`:** engine prompt variant, `declined` schema, cited-path check, and their tests.
- **Unit 3c (integration owner, after 3a and 3b):** CLI wiring, report sections, run test, `package.json`.

## Tests (written first)

- O-MAJOR: a grouped pull request with two routine updates and one major yields a routine run with two updates and one major run on its own branch from the same base SHA. With two eligible majors and `maxMajorsPerRun` 1, only the one from the older pull request runs, and the report lists the other as queued.
- O-DECLINE: the fake engine returns `declined` citing an existing decision file: state `declined`, no gates run, the worktree is finished, `updates.json` records the version. The next run does not select it. A new version of the same dependency is selected again. A cited path that does not exist gives `failed(incomplete)`.
- Budget: when the routine run and earlier majors used the daily budget down to less than `majorUsd`, no major starts and the report says why.
- Order: the routine run always completes before any major starts, also when the routine run fails.
- Report: the majors section carries the "Human review required" heading and, when both candidates exist, the lockfile note.
- `--update <key>` runs exactly that update and ignores the cap; it still honours `HALT.json`, the lock and cooldown.

## Automated success criteria

Run sequentially and keep every status.

1. `node --test scripts/deps-triage*.test.mjs`
2. `pnpm run test:release-contracts`
3. `pnpm run typecheck`
4. `pnpm run lint`
5. `pnpm run ci:fast`

## Manual success criteria (owner authorization required for step 1)

1. One real major attempt in the public pilot repository on its oldest open major update, cap 15 USD.
2. The outcome is one of `candidate-ready`, `declined` with an existing cited file, or a failed state with a report; in every case the remote and the primary checkout are unchanged (same checks as Phase 2).
3. If `candidate-ready`, the owner reads the report and the branch diff and says whether the migration is acceptable. This judgement is recorded in the phase notes; it is the first data point for pilot criterion S2.

## Exit

Stop for acceptance. Record: commit, the five command results, the real run's ID, cost, state and the owner's judgement, and retained resources with their next action.
