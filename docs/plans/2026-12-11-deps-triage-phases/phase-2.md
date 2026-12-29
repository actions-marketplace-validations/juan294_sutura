# Phase 2: routine batch run

Plan: [Dependency triage](../2026-12-11-deps-triage.md). Dependency: accepted Phase 1. This phase adds the run path for `routine` updates: worktree, sealed engine, tool-run verification, ledger, report and finish. Automated tests use temporary repositories and a fake engine. One real engine run happens only at the manual gate.

## Outcome

`pnpm run deps:triage -- run --repo <slug>` produces one of: `no-change` (nothing eligible), `candidate-ready` (a local branch `deps/triage-<runId>` whose gates the tool ran green, with a report), or a failed, held or blocked state with a report that says why and what to do. The primary checkout and the remote are unchanged in every case.

## Unit 0: engine contract probes (first, sequential)

Three engine behaviors are documented incompletely (plan E9). Before code depends on them, capture each from the real CLI in a scratch directory outside any repository, with `--model haiku` and a 0.25 USD cap for each probe. Save the JSON results as fixtures after `gitleaks dir`.

1. **Budget:** a prompt that needs several turns with `--max-budget-usd 0.01`. Record the exit code, `subtype` and `is_error`.
2. **Structured output:** a prompt with `--json-schema` for a two-field object. Record where the object appears and the result when the schema cannot be met.
3. **Denial:** `--permission-mode dontAsk --allowedTools "Read"` with a prompt that asks for a shell command. Record the `permission_denials` entry shape and the exit code.

If a probe contradicts E9, record the adjustment in the phase notes and adapt the result mapping before the dependent unit starts. A new decision is needed only if `--json-schema` or `--max-budget-usd` does not work at all.

## Files

| File | Change |
| --- | --- |
| `scripts/deps-triage-ledger.mjs` | New. Run records, update attempt counts, halt file, lock (through `acquireProcessLock`, `scripts/live-process-lock.mjs:22`). |
| `scripts/deps-triage-worktree.mjs` | New. Create and finish task-owned worktrees and branches with ownership checks. |
| `scripts/deps-triage-engine.mjs` | New. Sealed environment, prompt, result schema, engine invocation through an injected `spawn`. |
| `scripts/deps-triage-verify.mjs` | New. Gate runner, diff policy (imports `runMechanicalChecks` from `../packages/core/dist/index.js`), sensitive-path list, remote evidence. |
| `scripts/deps-triage-report.mjs` | New. Run report in Markdown and JSON. |
| `scripts/deps-triage.mjs` | Add `run`, `status`, `finish`, `resume`, `retry`. |
| `scripts/deps-triage-*.test.mjs` (one for each new module, plus `deps-triage-run.test.mjs`) | New. |
| `scripts/__fixtures__/deps-triage/fake-engine.mjs` and the probe captures | New. |
| `package.json` | Append the new test files to `test:release-contracts`. |

## State layout (all private, under `.sutura/deps-triage/`)

- `run.lock`: process lock for the whole tool.
- `HALT.json`: present only after a safety failure.
- `updates.json`: for each update key, failed-attempt count, last reasons, `needs-owner` and `declined` marks.
- `runs/<runId>/run.json`: state, repository, base SHA, branch, worktree path, creation record, engine PID, candidate SHA, cost, outcomes.
- `runs/<runId>/`: `inventory.json` (input), `prompt.md`, `engine-result.json`, `gates/<name>.log`, `report.md`, and an empty `gh-config/` directory used by the seal.

`runId` is a UTC timestamp such as `20261215T091000Z`. Run states: `planned`, `worktree-created`, `engine-running`, `verifying`, then one terminal state: `no-change`, `candidate-ready`, `failed(<reason>)`, `held(policy)`, `blocked(<reason>)`, `interrupted`.

## Run flow

```
@ runRoutine(repo, config) -> run
ctx: git(checkout), gh(read), engine(claude -p), ledger
pre: no HALT.json; run.lock acquired; inventory fresh
do:
  1. validate eligibility: routine, not cooling, under attempt limit
  2. lookup base: git fetch origin, SHA of origin/<integration>
  3. write run record, then create worktree and branch at base
  4. run install command, then engine in sealed env (budget cap)
  5. validate result, worktree clean, gates, diff policy, remote evidence
  6. write terminal state, report, attempt counts
br: if nothing eligible -> no-change, no worktree created
fail: step 5 finds a remote write -> write HALT.json, failed(safety)
```

Updated dependency code executes on the host during steps 4 and 5 (plan D9).

```
@ sealedEnv(baseEnv, runDir, repoEnv) -> env
ctx: none (pure)
pre: runDir/gh-config exists and is empty
do:
  1. compute allowlist: PATH, HOME, USER, LANG, TMPDIR, SHELL, TERM
  2. write repoEnv values (synthetic gate values)
  3. write git overrides: invalid pushurl, empty credential.helper
  4. write GIT_TERMINAL_PROMPT=0, GIT_ASKPASS and GIT_SSH_COMMAND=/usr/bin/false
  5. write GH_CONFIG_DIR=runDir/gh-config; omit GH_TOKEN and GITHUB_TOKEN
risk: HOME stays readable; the seal is not a sandbox
```

```
@ runEngine(worktree, prompt, config, cap, spawn) -> engineResult
ctx: claude -p --output-format json --json-schema --max-budget-usd
pre: cwd is the worktree; env is sealedEnv
do:
  1. write prompt.md (update list, quoted Step 5 rules, result schema)
  2. run engine with permission mode, tool lists, --strict-mcp-config
  3. parse stdout JSON; write engine-result.json
  4. validate structured_output against the schema
br: auth error -> blocked(engine-auth); budget or turn limit -> failed(budget); denials and no commit -> failed(permission-denied)
fail: stdout is not JSON -> failed(engine-output) with stderr tail saved
```

The prompt tells the engine: apply each listed update with the repository's package manager on the current branch; fix breakage that the updates cause; commit all work locally in small commits; never push, never contact GitHub, never edit files to make a check pass without fixing the cause; an update that cannot be fixed within the budget is `dropped` with a reason and its changes reverted; return the result object. It quotes `.claude/skills/rpi-triage/SKILL.md:322-337`.

Result schema (`structured_output`): `updates[]` with `key`, `outcome` (`applied`, `applied-with-fix`, `dropped`), `reason`, `commits[]`; and `notes`.

```
@ verifyRun(run, engineResult, repo) -> verdict
ctx: git(worktree), gates(spawn), core dist, git ls-remote
pre: engine exited
do:
  1. validate every input key has exactly one outcome with required reason
  2. validate worktree clean and branch ahead of base when any applied
  3. run every gate in order with timeout; keep each status and log
  4. compute diff base..HEAD; run runMechanicalChecks; list sensitive paths
  5. lookup remote refs; compare with run commits and deps/* pattern
br: step 1 fails -> failed(incomplete); step 2 -> failed(dirty-worktree); a gate fails -> failed(gates); a check fails -> held(policy)
fail: step 5 match -> failed(safety) and HALT.json
```

```
@ finishRun(runId) -> disposition
ctx: git(checkout), ledger
pre: run is terminal or interrupted
do:
  1. lookup creation record (path, branch, base SHA) in run.json
  2. validate worktree path and branch still match the record
  3. validate branch tip is the recorded candidate, the base, or integrated
  4. validate worktree has no uncommitted change
  5. run git worktree remove (no force) and git branch -d or -D per step 3
br: any validation fails -> retain; report the exact reason and identities
fx: run record gets removed, retained or cleanup-failed with details
```

`finish` never uses `--force` on a worktree. It deletes with `git branch -D` only when the tip equals the recorded candidate of a run that the owner finishes explicitly or that a newer run superseded.

## Work units

- **Unit 0:** contract probes (above).
- **Unit 2a `[batch-eligible]`:** `deps-triage-ledger.mjs` and its test.
- **Unit 2b `[batch-eligible]`:** `deps-triage-worktree.mjs` and its test.
- **Unit 2c `[batch-eligible]`:** `deps-triage-verify.mjs` and its test.
- **Unit 2d (after Unit 0):** `deps-triage-engine.mjs`, the fake engine and its test.
- **Unit 2e (integration owner, after 2a to 2d):** `deps-triage-report.mjs`, the CLI commands, `deps-triage-run.test.mjs` and `package.json`.

## Tests (written first)

The fixture is a temporary "fleet" repository: a bare origin, a clone with a `develop` branch, a `package.json` whose gate is a small Node script, and a test file. `gh` is an injected function that returns the Phase 1 fixtures. The engine is `fake-engine.mjs`, selected by `engine.bin`, which performs one scripted scenario and prints a result shaped like the Unit 0 captures. Git, worktrees, the gate runner and the ledger are real. Every test that spawns a process declares a timeout of at least 30 s.

- Happy path: two routine updates become two commits; state `candidate-ready`; report lists both; branch exists; O-PRIMARY holds.
- O-SEAL, O-EVIDENCE, O-COMPLETE, O-GATES, O-POLICY, O-CLEAN, O-RETRY, O-FINISH, O-BUDGET as defined in the plan.
- `no-change`: all updates cooling; no worktree and no branch are created.
- Lock: a second `run` while the first holds the lock exits non-zero and prints the PID; a lock left by a dead PID is reclaimed.
- Interrupted: a run record in `engine-running` with a dead PID becomes `interrupted` on the next `run`, its worktree is kept, and `finish` removes it after the checks.
- `blocked(engine-auth)` and `failed(permission-denied)`: the captured result shapes map to these states, and the report contains the recovery step named in the plan's stuck-state table.
- `resume`: removes `HALT.json`, records time and reason; `retry --update <key>` clears `needs-owner`.
- Report: the "changes outside manifests and lockfiles" section lists a changed `.github/` file and a changed test file with a flag.
- Engine mock contract: one test asserts that the fake engine's result has the same top-level keys as the real capture from Unit 0.

## Automated success criteria

Run sequentially and keep every status.

1. `node --test scripts/deps-triage*.test.mjs`
2. `gitleaks dir scripts/__fixtures__/deps-triage`
3. `pnpm run test:release-contracts`
4. `pnpm run typecheck`
5. `pnpm run lint`
6. `pnpm run ci:fast`

## Manual success criteria (owner authorization required for step 1)

1. One real run in the public pilot repository: `pnpm run deps:triage -- run --repo juan294/gh-glance`, cap 5 USD. Before it starts, tell the session that owns that repository, if one is live.
2. The report lists every eligible routine update with an outcome, the gate results and the engine cost.
3. `git ls-remote --heads origin 'deps/*'` in the pilot checkout prints nothing, and no remote ref equals a run commit.
4. In the pilot's primary checkout, `HEAD`, the current branch and `git status --porcelain` are the same as before the run.
5. `status` shows the retained worktree and branch with their owner record. They stay until the owner integrates or runs `finish`.

## Exit

Stop for acceptance. Record: commit, probe results and any adjustment, the six command results, the real run's ID, cost and state, and the retained resources with their next action.
