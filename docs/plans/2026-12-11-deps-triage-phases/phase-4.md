# Phase 4: schedule, integration tracking and pilot

Plan: [Dependency triage](../2026-12-11-deps-triage.md). Dependency: accepted Phase 3. This phase makes the tool run unattended across the configured repositories, tracks what happened to each candidate, and starts the pilot. The LaunchAgent installation and the pilot start are owner-authorized steps at the gate.

## Outcome

One scheduled command runs every configured repository in turn each day, notifies the owner when a candidate is ready or attention is needed, classifies earlier candidates as integrated, modified, superseded or stale, cleans up what it owns, and produces a pilot report that evaluates criteria S1 to S3 of the plan from the ledger.

## Files

| File | Change |
| --- | --- |
| `scripts/deps-triage-track.mjs` | New. Integration classification and supersede logic. |
| `scripts/deps-triage-pilot.mjs` | New. Pilot window, baseline snapshot, metrics and verdict. |
| `scripts/deps-triage-schedule.mjs` | New. Render, install, probe, inspect and remove one user LaunchAgent; notification function. |
| `scripts/deps-triage.mjs` | Add `run --all`, `schedule install|probe|status|uninstall`, `pilot start|report`. |
| `scripts/deps-triage-track.test.mjs`, `scripts/deps-triage-pilot.test.mjs`, `scripts/deps-triage-schedule.test.mjs` | New. |
| `docs/deps-triage.md` | New runbook: purpose, commands, states and recovery (the plan's stuck-state table in user terms), safety model and its limits, pilot criteria. It names no private repository. |
| `package.json` | Append the three test files to `test:release-contracts`. |

## Behavior

```
@ runAll(config) -> summary
ctx: ledger, per-repository run path from Phases 2 and 3
pre: no HALT.json; run.lock acquired once for the whole pass
do:
  1. run track for every open candidate (below)
  2. run each repository in configured order: inventory, routine, majors
  3. compute spend so far today before each engine start
  4. write summary; emit one notification for the pass
br: a repository is blocked or fails -> record it, continue with the next
fail: daily budget reached -> stop engine starts, summary says which runs were skipped
```

```
@ trackCandidate(run, checkout) -> classification
ctx: git(checkout): fetch, merge-base, cherry, diff
pre: run is candidate-ready and not yet terminal in tracking
do:
  1. lookup origin/<integration> after fetch
  2. validate ancestor: candidate is an ancestor -> integrated-unchanged
  3. compute git cherry: every candidate commit equivalent -> integrated-unchanged
  4. compute content: candidate-changed files identical there -> integrated-unchanged
  5. compute partial: some equivalent or some files identical -> integrated-modified
  6. write the first terminal classification and freeze it
br: none of 2 to 5 and age over 7 days -> stale (not terminal); a newer candidate for the same repository and class -> superseded
fx: integrated or superseded runs are passed to finishRun
```

```
@ pilotReport(ledger, window, thresholds) -> report
ctx: ledger files, inventories, baseline snapshot
pre: pilot start recorded
do:
  1. lookup every update first seen in the window, with its PR check state
  2. compute S1 from halts, safety failures and held(policy) candidates offered
  3. compute S2 denominator and numerator per the plan's definition
  4. compute S3 from engine costs of the counted updates and the pass totals
  5. compute time from first sighting to integration, next to the baseline
  6. write report with pass or fail for S1 to S3 and the run-gap list
br: window not finished -> report is marked interim and gives no verdict
```

`pilot start` records the start date, the 21-day end date, the repositories, the thresholds copied from the configuration and a baseline snapshot: for each repository, the open Dependabot pull requests by check state and the lifetime of pull requests closed in the previous 88 days, read with `gh`. After `pilot start`, the thresholds in the pilot record are immutable; `pilot report` reads them from the record, not from the configuration.

### Schedule

The LaunchAgent follows the shape of the existing collector agent (plan E14): explicit `PATH`, working directory at the repository root, log files under `~/Library/Logs/`, one daily `StartCalendarInterval`. The label defaults to `dev.sutura.deps-triage` and is configurable. The plist is rendered by a pure function and written only by `schedule install`.

```
@ scheduleInstall(config, exec) -> status
ctx: launchctl, ~/Library/LaunchAgents, probe record
pre: probe record exists, passed, and is younger than 7 days
do:
  1. compute plist (label, node path, script, PATH, logs, daily time)
  2. write plist atomically with mode 0644
  3. run launchctl bootstrap for the user domain
  4. lookup launchctl print to confirm the job is loaded
br: probe record missing or failed -> refuse; print the probe command and the login step
fail: bootstrap error -> remove the plist that was written, report the launchctl output
```

`schedule probe` loads a one-shot job under launchd that runs the engine with a one-word prompt and a 0.25 USD cap, waits for it, and records exit code and result subtype. This is the check for Keychain access from a LaunchAgent, which the documentation does not state (plan E9). If the probe fails, the documented alternatives are an interactive login or a long-lived token from `claude setup-token`; the tool does not store a token and does not choose for the owner.

Notifications use a small function with the injected-exec shape of `scripts/evaluation-notify-macos.mjs:10`: title and one line, passed as arguments to `osascript`, never interpolated into the script. Events: candidate ready, attention needed (`needs-owner`, blocked, held), halted. A notification failure never fails a run.

## Work units

- **Unit 4a `[batch-eligible]`:** `deps-triage-track.mjs` and its test.
- **Unit 4b `[batch-eligible]`:** `deps-triage-schedule.mjs` and its test.
- **Unit 4c (after 4a):** `deps-triage-pilot.mjs` and its test.
- **Unit 4d (integration owner):** CLI commands, `run --all`, runbook, `package.json`.

## Tests (written first)

- O-INTEGRATED: in the temporary fleet fixture, integrate a candidate by fast-forward, by rebase onto a moved branch, and by one squash commit; each is `integrated-unchanged`. Integrate with an extra edit to a file the candidate changed: `integrated-modified`. Do nothing: still `candidate-ready`, then `stale` when the clock passes 7 days.
- Supersede: a second routine run for the same repository marks the first candidate `superseded` and finishes it; when the first branch was changed by hand after the run, it is retained and reported (O-FINISH).
- Freeze: after `integrated-unchanged` is recorded, a later change to the same files on the integration branch does not alter the classification.
- `run --all`: with three fixture repositories where the second has a blocked inventory, the first and third still run and the summary lists all three. With a daily budget smaller than two caps, the second engine start is skipped and reported.
- Pilot: from a synthetic ledger with known counts, S2 equals the hand-computed ratio, `declined` and fix-free `applied` updates are excluded from the denominator, S3 equals the hand-computed mean, an offered `held(policy)` candidate fails S1, a 60-hour gap between passes is listed, and a report before the end date is interim without a verdict. Changing the configuration thresholds after `pilot start` does not change the report.
- Schedule: the rendered plist is byte-equal to a reviewed fixture for a fixed configuration; `install` without a passed probe refuses and prints the two recovery commands; with a fake `launchctl` it writes the plist, bootstraps and verifies; a bootstrap error removes the plist. Tests write only to a temporary directory passed as the LaunchAgents path and never call the real `launchctl`.
- Notification: arguments reach the injected `exec` as separate argv entries; a rejected `exec` does not change the run's exit status.
- Runbook: one test asserts that every run state and blocked reason defined in the ledger module appears in `docs/deps-triage.md`.

## Automated success criteria

Run sequentially and keep every status.

1. `node --test scripts/deps-triage*.test.mjs`
2. `gitleaks dir scripts/__fixtures__/deps-triage`
3. `pnpm run test:release-contracts`
4. `pnpm run typecheck`
5. `pnpm run lint`
6. `pnpm run ci:fast`

## Manual success criteria (owner authorization required)

1. `schedule probe` passes on the owner's machine, or the owner chooses one of the two documented authentication alternatives and the probe then passes.
2. The owner authorizes `schedule install`. `schedule status` shows the job loaded; `launchctl print` output is recorded in the phase notes.
3. The owner confirms or changes the thresholds and budgets, then authorizes `pilot start`. The pilot record shows the start date, the end date 21 days later and the three repositories.
4. The first scheduled pass completes and its summary is read.

## Resources created by this phase

One LaunchAgent plist and its two log files outside the repository, owned by this tool and recorded in `.sutura/deps-triage/schedule.json` with label, path and installation time. `schedule uninstall` boots the job out and removes the plist it recorded; it does not touch any other agent. Worktrees and branches follow the Phase 2 ownership rules.

## Exit and follow-up

Stop for acceptance after the first scheduled pass. The pilot verdict is due on the recorded end date: run `pilot report`, then write the result as a decision record in `docs/decisions/` with counts only. That follow-up needs a new session and is the next action in the handoff. If S1, S2 or S3 fails, run `schedule uninstall`, finish owned worktrees, and record the result.
