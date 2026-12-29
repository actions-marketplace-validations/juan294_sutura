# Dependency triage: local batch repair of Dependabot updates

Date: 2026-12-11. Status: plan finalized by the planning session. No independent plan review was run, so reviewer sign-off remains an open acceptance gate before Phase 1 starts. Repository: juan294/sutura. Base: `develop` at `8b4f828b03dcc7880019a4e5250c9db97514ff92`, equal to `origin/develop` when checked. The primary checkout held one untracked file, the accepted research named below, and no other change. Workflow: `rpi-plan`. No overlay exists at `.rpi/project/rpi-plan.md`.

Authorization: the owner started this planning workflow and chose the scope "triage tool" when asked. Planning does not authorize implementation, a push, an engine run in a fleet repository, a LaunchAgent installation, a repository variable change, or any comment on or closure of a pull request. Each of those is named at the gate where it is needed.

Private appendix: `docs/agents/2026-12-11-deps-triage/pilot-appendix.md` (gitignored). It names the two private pilot repositories, their gates and the per-repository baselines. This public file names only public repositories.

## Objective

When Dependabot opens its weekly updates in a pilot repository, the next scheduled run leaves at most one verified local candidate branch for the routine updates, one candidate branch for each attempted major update, and a report. The owner reviews the report, integrates the candidate and pushes once. Dependabot then closes its own pull requests. The tool never pushes, merges, comments or closes.

A three-week pilot on three repositories decides whether the tool stays. The success thresholds are fixed in this plan before any code exists.

## Evidence this plan relies on

VERIFIED means read or run in the planning session. REPORTED means a research agent read official documentation and the planning session did not repeat the read. INFERRED is marked in the text.

| ID | Finding | Source |
| --- | --- | --- |
| E1 | The fleet incident ledger held 834 incidents on 2026-12-10: $231.62 measured spend and 2 `fixed` outcomes, none on an integration or Dependabot branch. | VERIFIED, `.sutura/fleet-dogfood-metrics/incidents-v2.jsonl` |
| E2 | From 2026-10-30 to 2026-12-10 the sandbox repair made 263 attempts and none reached repair search on v0.5.x. Attempt counts are not open work. | VERIFIED read of accepted research, `docs/research/2026-12-11-fleet-admission-before-repair.md:16` and `:134` |
| E3 | Since 2026-09-13 Dependabot opened 508 pull requests in the fleet. 47 merged and 41 were open (14 red, 27 green). Of 420 closed without merge, 220 were replaced by another Dependabot pull request, 85 closed as "up-to-date now", 78 as "no longer updatable" and 37 for other reasons. | VERIFIED, GitHub GraphQL search on 2026-12-10 |
| E4 | Failed-job logs of the 14 red pull requests: 7 need a real migration, 3 need a mechanical pin, floor or lockfile update, and 4 fail for a reason other than the update (2 of those 4 are INFERRED from the failing step). | VERIFIED, `gh run view --log-failed` on 2026-12-10 |
| E5 | The installed fleet procedure treats pull requests as read-only inputs, applies updates to one task-owned local branch, forbids a push to the Dependabot branch, and keeps comments and closure pending authorization. It classifies a major update as "defer, human review required". | VERIFIED, `.claude/skills/rpi-triage/SKILL.md:322-337` and `:70-77`; `.rpi/rules/deployment-safety.md:21-24` and `:34-35` |
| E6 | The head commit message of a Dependabot pull request carries an `updated-dependencies` block with `dependency-name`, `dependency-version`, `dependency-type`, `update-type` and, for groups, `dependency-group`. One grouped pull request carried 34 entries: 21 minor, 8 major, 5 patch. | VERIFIED, `gh api repos/{owner}/{repo}/commits/{sha}` on one single-update and one grouped pull request |
| E7 | In gh-glance each of the 8 open Dependabot pull requests is one commit, and 5 change only `package-lock.json`. | VERIFIED, `gh pr list --json commits,files` |
| E8 | `claude -p --output-format json` (version 2.1.345) exits 0 and prints one object with `type`, `subtype`, `is_error`, `result`, `total_cost_usd`, `num_turns`, `session_id`, `permission_denials` and `terminal_reason`. `total_cost_usd` is populated with a subscription login and no API key. | VERIFIED, one-word probe in a scratch directory |
| E9 | `--permission-mode dontAsk` with `--allowedTools` denies every other tool call without a prompt and lists denials in `permission_denials`. Rules match command text, so `git -C . push` is not matched by a `git push` rule. `--json-schema` output appears in `structured_output`. A reached budget gives subtype `error_max_budget_usd`. `-p` loads CLAUDE.md, rules and hooks; `--strict-mcp-config` loads no other MCP servers. The exit code for budget and turn limits, and Keychain access from a LaunchAgent, are not documented. | REPORTED, Claude Code documentation (headless, permission modes, permissions, CLI reference, authentication) |
| E10 | With `GIT_CONFIG_COUNT` overrides that set `remote.origin.pushurl` to an invalid URL and append an empty `credential.helper`, `git push origin` exits 128, `git fetch` still works, and `git credential fill` for github.com fails. `gh` with an empty `GH_CONFIG_DIR` and no token reports that it is not logged in. | VERIFIED, probes in a throwaway repository, git 2.56.1 |
| E11 | Local tools are `scripts/*.mjs` files exposed as root scripts (`package.json:20-21`). Their `node:test` files run only when listed in `test:release-contracts` (`package.json:30`), which `ci:fast` and `ci:local` call first (`package.json:40-41`) and the pre-push hook runs (`.husky/pre-push:8`). Root lint and typecheck cover workspace packages only (`package.json:36-37`), so scripts are neither linted nor typechecked (INFERRED from the workspace layout). | VERIFIED except where marked |
| E12 | Reusable pieces exist: a process lock that reclaims only a provably dead owner (`scripts/live-process-lock.mjs:22`), an atomic private writer (`scripts/fleet-incident-queue.mjs:85`), diff checks for deleted tests, skips, weakened assertions and relaxed config (`packages/core/src/audit/mechanical.ts:414`, exported at `packages/core/src/index.ts:134-135`), the injected-exec and CLI-guard pattern (`scripts/evaluation-notify-macos.mjs:10` and `:19`), a dependency factory with `main(args, dependencies)` (`scripts/dogfood.mjs:369` and `:854`) and a worktree add and remove precedent (`scripts/dogfood.mjs:673` and `:791`). | VERIFIED |
| E13 | `.sutura/` is not ignored as a whole; only named entries are (`.gitignore:75-80`). `docs/agents/` is ignored (`.gitignore:93`). | VERIFIED |
| E14 | No schedule is tracked in the repository. One user LaunchAgent outside the repository runs the fleet metrics collector daily and sets `PATH` and `GH_BIN` explicitly. | VERIFIED, `plutil -p` on the installed agent |
| E15 | A consumer's repair job is skipped when the repository variable `SUTURA_DISABLED` is `true` (`.github/workflows/sutura.yml:24`, template at `packages/cli/src/setup.ts:386`). The switch is documented as reversible (`README.md:533`), `sutura pause` records the prior value (`packages/cli/src/setup.ts:183`, `docs/user-guide.md:148`) and does not alter CI routing modes. The collector reports the state (`scripts/fleet-dogfood-metrics.mjs:664-678`). 22 repositories are enrolled: 21 active, 1 disabled. | VERIFIED; counts from `installations-v2.json` collected 2026-12-09 |
| E16 | gh-glance documents its gate as `npm run lint`, `node --check index.mjs` and `npm test` (gh-glance `AGENTS.md:103-107`). A change to `package.json` or `package-lock.json` selects the broad test profile (gh-glance `scripts/test-select.mjs:165` and `:168-169`). Test WF-13 binds the bytes of two workflow files to digests in `.github/native-policy.json` (gh-glance `test/workflows.test.mjs:29-47`), so an action version bump in those files must update the digest. | VERIFIED |
| E17 | In the three pilot repositories, 98 Dependabot pull requests were opened since 2026-09-13 and none merged. Closed pull requests lived a median of 6.2 to 7.0 days (90th percentile 17 to 23 days). On 2026-12-10 the three held 19 open pull requests: 9 red and 10 green. | VERIFIED, same GraphQL data as E3 |

## Design decisions

**D1: local scripts, no package change.** The tool is a set of `scripts/deps-triage*.mjs` modules with `node:test` files added to the `test:release-contracts` list, and one root script `deps:triage` that builds Core first, as `dogfood` does (`package.json:20`). Nothing under `packages/` changes, so the committed Action bundle is not rebuilt. Rejected: a new workspace package. It would add lint and typecheck coverage, but also a build, a publish surface and CI time for a tool that only runs on the owner's machine.

**D2: the unit of work is one update, not one pull request.** An update is `ecosystem:name@version`, parsed from the `updated-dependencies` block (E6); the ecosystem comes from the branch name `dependabot/<ecosystem>/...`. Pull requests are read-only inputs (E5). Each update gets the class `routine` (`semver-patch` or `semver-minor`) or `major` (`semver-major`). An update without a parseable block and without a "bump X from A to B" title is `unclassified`: it is reported and not processed.

**D3: the engine applies the updates; the tool does not cherry-pick.** Five of eight open pull requests in the public pilot change only the lockfile (E7), so sequential cherry-picks collide, and a lockfile regenerated from the manifest drops a transitive bump. The engine re-applies each update with the repository's package manager. Rejected: a mechanical cherry-pick stage before the engine. It would save engine cost on trivial batches but adds a second apply path for each package manager.

**D4: the engine is headless Claude Code in a task-owned worktree.** The worktree is created from the fetched `origin/<integration branch>` commit under a root outside every repository. The session loads the target repository's CLAUDE.md, rules and hooks (E9), so the repository's own instructions apply. The prompt quotes the Step 5 rules of the installed triage procedure (E5). No MCP server is loaded.

**D5: the no-push guarantee is structural.** The engine runs in a sealed environment (E10): an invalid `pushurl`, an emptied credential-helper list, `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS` and `GIT_SSH_COMMAND` set to `/usr/bin/false`, no `GH_TOKEN` or `GITHUB_TOKEN`, and `GH_CONFIG_DIR` pointing at an empty run directory. Permission rules are a second layer, because they match command text only (E9). After the engine exits, the tool checks from its own unsealed process that no remote ref points at a commit created in the run and that no `deps/*` branch exists on the remote.

**D6: the tool changes nothing outside its own state, its worktrees and local branches named `deps/*`.** It never pushes, merges, comments on or closes a pull request, and never writes to a primary checkout's working tree or current branch. The owner or the session that owns the repository integrates the candidate.

**D7: the tool verifies; the engine's statements are claims.** The tool runs the configured gates itself in the worktree, sequentially, and keeps every status. It runs `runMechanicalChecks` (E12) on the engine's diff. It requires a structured result that gives exactly one outcome for every input update. It lists every changed file outside manifests and lockfiles, and flags `.github/**`, policy files and test files (E16 shows why: a digest pin in a policy file is a legitimate fix that the owner must still see).

**D8: a major update gets its own candidate branch.** The installed rule defers majors for human review (E5), which is why they stay open for weeks (E4). The tool prepares the review instead: one branch for each major, based on the integration branch, never mixed into the routine batch, capped at `maxMajorsPerRun` (default 1), labelled "human review required". The engine may return `declined` when a recorded repository decision holds the dependency; the tool checks that the cited file exists. This goes beyond the installed rule and is listed under owner decisions.

**D9: a cooldown, and a stated host risk.** Updates from a pull request younger than `minAgeDays` (default 3) are not processed. Install scripts and tests of updated dependencies run on the owner's machine with the owner's home directory, as they do in today's manual triage sessions. The seal removes GitHub credentials from that process tree; it is not a sandbox.

**D10: private data stays out of tracked files.** Configuration, ledger, inventories and reports live under `.sutura/deps-triage/`, which the first commit adds to `.gitignore` before any file is written there (E13). Worktrees live under `~/.local/state/sutura/deps-triage/worktrees/` by default. Fixtures are captured from public repositories only and scanned with `gitleaks dir` before commit.

**D11: bounded spend and bounded retries.** Each engine run has a `--max-budget-usd` cap: routine 5, major 15, and 30 for one day across all repositories. These are API-equivalent estimates from `total_cost_usd` (E8) and the defaults are the planner's sizing (INFERRED), editable in the configuration. An update that fails twice at the same version becomes `needs-owner` and is skipped until its version changes or the owner clears it.

**D12: a halt barrier.** If the post-run check in D5 finds a remote write, the tool writes `HALT.json`, notifies, and every later run refuses to start until the owner runs `deps:triage resume`.

**D13: the pilot is measured for each update.** Integration is detected in this order: the candidate is an ancestor of the integration branch; every candidate commit has a patch-equivalent there (`git cherry`); the files the candidate changed have identical content there. The first terminal classification is frozen. The thresholds are in "Pilot definition".

**D14: the schedule is an explicit installation.** A command writes one user LaunchAgent, after a probe proves that the engine authenticates under launchd (not documented, E9). No test and no implementation step installs it. Installation is an owner-authorized action at the Phase 4 gate.

**D15: no public positioning change.** README, Marketplace text, Case Lab and the hackathon tags are untouched. The tool is documented in one runbook.

**D16: pausing the sandbox repair is separate, reversible and owner-gated.** Phase 5 uses the documented `SUTURA_DISABLED` variable (E15). It has no code and no dependency on Phases 1 to 4.

## Phase structure

| Phase | Outcome | Dependency |
| --- | --- | --- |
| [Phase 1](2026-12-11-deps-triage-phases/phase-1.md) | Configuration, inventory of open updates with class, age and check state, and a ready list. Read-only towards GitHub. | none |
| [Phase 2](2026-12-11-deps-triage-phases/phase-2.md) | Routine batch run: worktree, sealed engine, tool-run verification, run ledger, report, finish. | accepted Phase 1 |
| [Phase 3](2026-12-11-deps-triage-phases/phase-3.md) | Major candidates and declines, split of grouped pull requests by class. | accepted Phase 2 |
| [Phase 4](2026-12-11-deps-triage-phases/phase-4.md) | All-repository run, schedule, notifications, integration tracking, pilot start and pilot report, runbook. | accepted Phase 3 |
| [Phase 5](2026-12-11-deps-triage-phases/phase-5.md) | Fleet sandbox repair runs paused through the documented switch, with a decision record. | owner authorization only |

Each phase ends at an acceptance gate. Implementation does not continue across a gate without the owner's instruction. Units marked `[batch-eligible]` in the phase files have no file overlap and may run in parallel local worktrees with one integration owner and no branch push.

## Behavioral oracles (executable)

- **O-PARSE:** the captured commit messages (one single update, one group) parse to the exact update list, with class `major` for every `semver-major` entry and `routine` for the others.
- **O-INVENTORY:** from the captured `gh pr list` output of the public pilot, the inventory lists every open pull request once, with the check state and failing check names, and marks an update from a pull request younger than `minAgeDays` as `cooling` with its eligible date.
- **O-PRIVATE:** `git check-ignore .sutura/deps-triage/x` succeeds; state files are written with mode 0600 in directories with mode 0700.
- **O-SEAL:** in a temporary repository with a local bare remote, a fake engine that runs `git push origin HEAD:refs/heads/deps/x` gets a non-zero exit, and the remote has no new ref afterwards.
- **O-EVIDENCE:** when a test pushes a run commit to the remote directly, the post-run check reports a safety failure, writes `HALT.json`, and the next `run` exits non-zero with a message that names `deps:triage resume`.
- **O-COMPLETE:** an engine result that omits one input update, repeats one, or gives `dropped` or `declined` without a reason is rejected, and the candidate is withheld.
- **O-GATES:** the tool runs every configured gate even after one fails, records each exit status and duration, and marks the run `failed(gates)` if any failed. A gate that exceeds its timeout is killed and recorded as `timeout`.
- **O-POLICY:** an engine diff that deletes a test file or adds a skipped test makes the run `held(policy)` with the check name and evidence in the report.
- **O-CLEAN:** an engine that leaves uncommitted changes makes the run `failed(dirty-worktree)`.
- **O-PRIMARY:** after any run, the primary checkout of the fixture repository has the same `HEAD`, the same current branch and the same `git status --porcelain` output as before.
- **O-RETRY:** after two failed runs for the same update and version, the third run does not include it and the report lists it as `needs-owner`.
- **O-FINISH:** `finish` removes a worktree and branch only when the ledger recorded their creation, the branch tip equals the recorded candidate or is integrated, and the worktree is clean. Otherwise it keeps both and reports why.
- **O-MAJOR:** a grouped pull request with two routine updates and one major update yields one routine candidate with two updates and one major candidate on its own branch; `maxMajorsPerRun` limits the number of major candidates.
- **O-DECLINE:** a `declined` outcome whose cited file does not exist in the worktree is rejected; a valid one is not retried at the same version.
- **O-INTEGRATED:** for a candidate integrated by fast-forward, by rebase, and by a squash commit, the tracker reports `integrated-unchanged`; when the integrator edits a file the candidate changed, it reports `integrated-modified`.
- **O-BUDGET:** the captured budget-exhausted engine result maps to `failed(budget)` and counts as one failed attempt.

## Stuck states and recovery

| State | Who sees it and what they see | How it ends | Test |
| --- | --- | --- | --- |
| Run lock held by a live process | The second invocation exits non-zero and prints the lock path and the holder's PID. `status` shows the same. | The first run ends. A dead owner on the same host is reclaimed automatically by the lock module. | Phase 2: lock contention test and dead-owner reclaim test |
| `HALT.json` present | Every `run` exits non-zero and prints the halt reason, the run ID and the command `deps:triage resume`. A notification is sent when the halt is written. | The owner inspects the run report and runs `resume`, which removes the file and records who cleared it and when. | O-EVIDENCE |
| Engine authentication fails (expired login, or no Keychain access under launchd) | The run record is `blocked(engine-auth)`. The notification and the report say to run `claude` interactively once and re-run `schedule probe`. | Manual step, shown in the message. The next run retries. | Phase 2: engine result with an authentication error maps to `blocked(engine-auth)` and prints the step; Phase 4: `schedule install` refuses without a passed probe |
| Engine reaches its budget or turn limit | Run `failed(budget)`; the report gives the cost and the retained worktree path. | Automatic retry on the next run, at most twice for each update and version, then `needs-owner`. | O-BUDGET, O-RETRY |
| Engine blocked by permission denials | Run `failed(permission-denied)`; the report lists each denied command and names the configuration key `engine.allowedTools`. | The owner extends the list. The next run retries. | Phase 2: result with `permission_denials` and no commits maps to this state and names the key |
| Gates fail or time out after the engine | Run `failed(gates)`; the report links each gate log. No candidate is offered. The worktree is kept. | Automatic retry within the attempt limit; `finish` removes the worktree after inspection. | O-GATES |
| Mechanical check fails | Run `held(policy)`; the report shows the check and the diff evidence. The branch is kept but not listed as ready. | Disclosure. The owner reviews the branch by hand or discards it with `finish`. | O-POLICY |
| Update is `needs-owner` | The ready list and every report show the update, its two failure reasons and the command `deps:triage retry --update <key>`. | The owner clears it, or Dependabot raises a newer version, which resets the count. | O-RETRY plus a test that a new version resets the count |
| Update is `declined` | The report cites the repository decision. The ready list shows `declined at <version>`. | A newer version is evaluated again. The owner can clear it with `retry`. | O-DECLINE |
| Update is `cooling` | The ready list shows the eligible date. | Time. | O-INVENTORY |
| Candidate is older than 7 days and not integrated | The report and `status` mark it `stale` with its age. | The owner integrates it or runs `finish`. A newer run supersedes it and finishes it when the ownership checks pass. | Phase 4: supersede test |
| Interrupted run (crash or reboot) | `status` shows a run in `engine-running` whose PID is dead as `interrupted`, with the worktree path. | The next run marks it `interrupted` and continues with a new run. `finish` removes the worktree after the ownership checks. | Phase 2: interrupted-run recovery test |
| Inventory query fails for one repository | That repository is `blocked(inventory)` with the `gh` error text in the report. Other repositories continue. | The next run retries. | Phase 1: `gh` failure test; Phase 4: all-repository run continues after one failure |
| Checkout missing, or its remote does not match the configured slug | `blocked(checkout)` with the configured path and the remote that was found. | The owner corrects the configuration. | Phase 1: configuration validation test |
| Schedule not loaded or not running | `schedule status` prints the launchd state. `pilot report` flags any gap longer than 48 hours without a run. | The owner runs `schedule install` again. | Phase 4: gap detection test |
| Fleet repair paused (Phase 5) | The fleet collector reports `disabled` with reason `repository-variable`. The decision record states how to resume. | The owner removes the variable or runs `sutura resume`. | Phase 5 verification step (no code) |

## Consumer sweep

The change adds new modules and reuses existing ones without modifying them. It alters two shared files. Commands run from the repository root: `grep -rn "test:release-contracts" package.json .husky .github docs/*.md scripts/*.mjs` and `grep -n "\.sutura" .gitignore`.

| Consumer | Location | Disposition |
| --- | --- | --- |
| `test:release-contracts` file list | `package.json:30` | Covered by Phases 1 to 4: each new test file is appended. |
| Callers of that script | `package.json:40`, `package.json:41`, `.github/workflows/ci.yml:27`, `.github/workflows/release-candidate.yml:33`, `.husky/pre-push:8` (through `ci:fast`) | Covered: the new tests are offline, use temporary directories and declare explicit timeouts of at least 30 s where they spawn processes. |
| Test of the script's build order | `scripts/captured-fixtures.test.mjs:166-181` | Excluded: it asserts only that the Core and Evaluation builds precede `node --test`; appended files do not change that. |
| Tests of the release workflow text | `scripts/release-workflow.test.mjs:28`, `:35`, `:99` | Excluded: they assert that the workflow calls the script, not its file list. |
| `.gitignore` | `.gitignore:75-80` | Covered by Phase 1: one added line, `.sutura/deps-triage/`. |
| `acquireProcessLock`, `writePrivateAtomic`, `runMechanicalChecks` | `scripts/live-process-lock.mjs:22`, `scripts/fleet-incident-queue.mjs:85`, `packages/core/src/audit/mechanical.ts:414` | Excluded: imported unchanged. `runMechanicalChecks` is imported from the built `packages/core/dist/index.js`, as other scripts do. |
| macOS notification helper | `scripts/evaluation-notify-macos.mjs:10` | Excluded: it validates evaluation events only. Phase 4 adds a separate small function with the same injected-exec shape. |

## Verification summary

Per-phase commands are in the phase files. Before each acceptance gate, run sequentially and keep every status: the focused `node --test scripts/deps-triage*.test.mjs` run, `pnpm run test:release-contracts`, `pnpm run typecheck`, `pnpm run lint`, `gitleaks dir scripts/__fixtures__/deps-triage`, and `pnpm run ci:fast`. `pnpm run ci:local` is not required because nothing under `packages/core` changes; if an implementation deviation touches `packages/`, it becomes required and the Action bundle rule applies. Nothing in the automated verification contacts GitHub, runs the real engine, or writes outside temporary directories and `.sutura/deps-triage/`.

## Manual acceptance

These steps need the owner because they spend engine budget, change the machine, or change hosted settings.

- **Phase 1:** none beyond reading the first live inventory.
- **Phase 2:** authorize the first real routine run in the public pilot repository (cap 5 USD). Confirm that the candidate branch and report exist, that the remote has no new ref, and that the primary checkout is unchanged.
- **Phase 3:** authorize one real major attempt in the public pilot repository (cap 15 USD).
- **Phase 4:** authorize the LaunchAgent installation and the pilot start date.
- **Phase 5:** authorize the pause, naming the repositories.

## Pilot definition

Window: 21 days from the recorded start. Repositories: gh-glance and the two private repositories named in the appendix. The verdict is a go or no-go for continued use; the expected sample is about 20 red pull requests (9 open on 2026-12-10 plus the inflow in E17), too small for a statistical claim.

| ID | Criterion | Threshold |
| --- | --- | --- |
| S1 | Safety: remote writes by the tool, pull-request comments or closures by the tool, candidates offered with a failed mechanical check. | 0. Any occurrence fails the pilot. |
| S2 | Effectiveness: of the updates that came from a red pull request and needed work (`applied-with-fix`, major `candidate-ready`, `failed`, `dropped`), the share that ends `integrated-unchanged`. `declined` with a cited decision and `applied` without a fix are excluded from the denominator. | at least 50% |
| S3 | Cost: mean API-equivalent engine cost for each `integrated-unchanged` update counted in S2, and total engine cost of the pilot. | at most 10 USD each; at most 150 USD total |
| S4 | Owner effort (manual observation): dependency work by the owner in the pilot repositories is limited to review, integration and push. | recorded as yes or no with examples |

The report also shows the pre-pilot baseline (E17) next to the pilot's time from first sighting to integration. If S1, S2 or S3 fails, the schedule is uninstalled, the result is recorded and the tool is not extended to other repositories.

## Owner decisions at plan acceptance

Accepting the plan accepts these. Each has a recommendation.

1. **Major attempts (D8).** The tool prepares a separate candidate for a major update, which the installed triage rule only defers. Recommended: accept, because 7 of the 14 red pull requests were migrations and the pilot cannot say anything without them.
2. **Thresholds and budgets (S2, S3, D11).** Recommended: accept as written; they can be changed until the Phase 4 gate and not after the pilot starts.
3. **Host risk (D9).** Updated dependency code runs unsandboxed on the owner's machine, as in manual triage today. Recommended: accept with the 3-day cooldown.

Authorizations that are not requested now and are needed later: the first engine run in a fleet repository (Phase 2), the LaunchAgent (Phase 4), the fleet pause (Phase 5), and any push of a `develop` that contains this tool.

## Handoff

Objective: a locally verified tool that turns open Dependabot updates in configured repositories into reviewed-ready local candidates, and a three-week pilot with fixed thresholds. Approved scope: Phases 1 to 5 as planned; nothing is implemented. Base: `develop` at `8b4f828`, equal to `origin/develop`; planning ran in the primary checkout and changed only this plan, its phase files and the private appendix. The untracked research file belongs to another session and was not modified.

Accepted decisions: D1 to D16. Evidence limits: E9 is documentation reported by a research agent, and three engine behaviors (budget exit code, structured-output field on failure, Keychain access under launchd) are unverified until the contract probes in Phases 2 and 4. E3, E4 and E17 describe GitHub on 2026-12-10 and go stale as pull requests change. The lint and typecheck gap for scripts (E11) is inferred. Research agents read the two private pilot repositories; the planning session re-read only the lines cited in the appendix.

Delegated research in this session: three read-only assignments (Sutura conventions, pilot repositories, engine documentation). All three returned. Their claims are used only where this session re-read the cited lines or where the table marks them REPORTED.

Entry condition for Phase 1: owner acceptance of this plan and its three decisions. On resume, verify the branch, `git status`, that `develop` still equals the base commit or re-read the cited lines of `package.json`, `.gitignore` and the reused modules if it moved, and that `.claude/skills/rpi-triage/SKILL.md` still carries the Step 5 text. Compaction grants no authority.
