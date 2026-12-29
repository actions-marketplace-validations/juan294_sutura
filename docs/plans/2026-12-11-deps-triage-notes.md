# Dependency triage implementation handoff

The implementation request covers all phases of 2026-12-11-deps-triage.md and local integration after completion. The base is local develop at 8b4f828b03dcc7880019a4e5250c9db97514ff92. The implementation branch is feat/deps-triage in the sibling sutura-worktrees/deps-triage checkout. The repository has no rpi-implement project overlay. No overlay overrides applied.

## Phase 1 accepted on 11 December 2026

- [x] Unit 1a. Configuration checks validate paths and origins and keep an individual checkout failure visible. See scripts/deps-triage-config.mjs:151.
- [x] Unit 1b. The inventory reads every page of open pull requests, resolves checks at each captured head SHA and preserves every PR association for an update. See scripts/deps-triage-inventory.mjs:139.
- [x] Unit 1c. The CLI writes daily inventories atomically under a private directory and displays check failures, classes and eligibility. See scripts/deps-triage.mjs:36 and package.json:20.

The privacy ignore was the first commit, f54a79f. Phase 1 implementation is 74befc6. The reviewer approved scoped SHA-256 digest 7d238b5cb026e080b96cbeb5d1dc7ad2d458b96392a85dd2f657b611fba20eaa. Compute it from the repository root with the command below. Node was v24.24.0 and pnpm was 11.22.0.

```sh
shasum -a 256 .gitignore package.json docs/adoption/deps-triage-config.example.json scripts/deps-triage*.mjs scripts/__fixtures__/deps-triage/* | shasum -a 256
```

All seven phase checks exited 0 in the specified order. The focused run passed 16 tests. Gitleaks found zero leaks in the public fixture directory. Release contracts passed 668 tests. Typecheck and lint passed. The fast CI command verified the bundle, passed 3 README tests, 260 Action tests and 297 CLI tests, and reran the release contracts. Git confirmed the private configuration path is ignored. Additional focused coverage measured 94.63% of lines and 90.79% of branches across the three new modules. The CLI and focused tests exercised real local Git repositories. The live smoke test used the normal pnpm entry point.

At 08:42 CET, the live inventory had 19 open PRs and 92 repository-scoped update keys. An independent gh pr list query matched the complete set of PR numbers in each pilot repository. The public pilot had 8 PRs and 9 updates. The other pilots had 3 and 8 PRs. Nine of the 19 PRs had failing checks. Per-repository receipts, private configuration, reports and individual logs stay local. The implementation receipts are in the primary checkout under docs/agents/2026-12-11-deps-triage/implementation/.

The independent reviewer required rejection of a public or symlinked configuration. The regression test failed before the fix and passed afterward (scripts/deps-triage-cli.test.mjs:70). The CLI checks the configuration type and permissions before loading it (scripts/deps-triage.mjs:51). In the simplify pass the CLI reused its inventory directory path. The collector already reused the atomic writer and cached results by head SHA. The full phase gates ran after this edit. The private implementation dispatch passed structural validation.

## Deviations

- The plan proposed two CLI reads per PR inventory. The implementation uses paginated GraphQL reads for open PRs and for the check contexts at each immutable head. This avoids fixed result limits. The owner-facing command and the independent live count use the planned interfaces.
- One public transitive update had a valid name and version but no update type in its commit metadata. A matching single-update title supplies the version change. Ambiguous updates stay unclassified.
- The public pilot's checked-in selection script defines a broad dependency profile. The private configuration uses its eight selections individually, preserving per-selection status and the 60-minute PTY timeout.

## Remaining decisions and review findings

The independent pre-implementation review approved Phase 1. It identified a conflict in Phase 2 between the structural no-publication claim and the planned host execution. A linked worktree shares Git metadata, and hooks, install commands and tests inherit the owner account's filesystem access. Inspecting current remote refs cannot establish the history of earlier remote writes or PR actions. Before a live engine run, the owner must select an enforced isolation boundary or accept the precise narrower host guarantee. The one-time Claude probes and real pilot runs also have explicit budgets. At Phase 1 acceptance, no engine call had run.

The following review findings remain open for their respective phases.

- Phase 2 must bind outcomes to actual dependency changes and recheck HEAD and cleanliness after gates. Remote evidence must also run on failure. Retry and decline state must be scoped by repository and update.
- Phase 4 must preserve ambiguous integration evidence and avoid superseding unrelated majors. A schedule installation must preserve existing jobs and plists with an unowned identity.
- Phase 4 requires an approved LaunchAgent and pilot start. Phase 5 requires an explicit set of repositories to pause and separate authorization for any hosted change. A push requires separate owner authorization.

The implementation worktree and its private inventory remain owned by this task pending continuation. No pilot candidate worktrees, task services, schedulers or hosted changes were created. Preserve the private state before final integration and worktree removal.


## Phase 2 execution boundary and contract probes

Juan approved the three contract probes and the recommendation to isolate untrusted code on 11 December. The original host execution would have shared the owner's filesystem and Git metadata. The revised design uses a restricted host Claude Max process with a single tool that executes inside an identified Docker worker. Installs, hooks and gates can only access the worker's own Git metadata and its disposable filesystem. Worker verification starts from a frozen Git bundle. A credential-free bridge permits public npm metadata and tarball reads. The Docker control socket and publication credentials stay on the host. The owner decision supersedes D4, D5, D9 and the original permission-list recovery guidance where those assumed host execution.

The installed CLI was 2.1.345. Four redacted fixtures preserve the result shape. Structured success exited 0 with structured_output. An unsatisfiable two-field schema exited 1 with error_max_structured_output_retries. A denied scratch file creation exited 0 and returned a permission_denials entry. An ordinary harmless printf was allowed. A $0.01 probe completed below its threshold. At a $0.0001 threshold the CLI exited 1 with error_max_budget_usd and reported $0.0007324. Its threshold is checked between turns. These contract captures reported $0.02376375 API-equivalent usage in total. A separate restricted-controller probe used exactly one fixture worker call and returned one structured outcome at $0.00141248. The receipt is held privately alongside the other implementation evidence.

Juan authorized the CLI stop settings of $5 for the routine trial and $15 for the major trial, with actual usage recorded including any last-turn overrun. Both use Claude Max with paid API fallback disabled.


The local Phase 2 implementation is f3dd4ae. The reviewed source digest was 67430dde5b8bb0877b4df8e649902d49ff28856d1ffa29454e90486aec4c7a2b using the Phase 1 digest command. All six phase gates exited 0 in order. The focused run passed 72 tests, release contracts passed 724, and Gitleaks found zero leaks. Typecheck, lint, and fast CI passed. Build and committed bundle verification ran through fast CI.

| Independent review finding | Disposition |
| --- | --- |
| Worker and host-worktree crash recovery | Receipts precede worker allocation and host worktree creation. Recovery identifies incomplete ownership, removes proven disposable workers, and records live and unknown owners. A live engine no longer prevents recovery of an independently dead run. |
| Gate timeout could leave surviving processes or prevent later gates from running | Timeout removes the entire owned worker. The next gate receives a new worker seeded at the same frozen commit. Every gate retains its own exit status and log. |
| Candidate code could affect pre-gate proof | A separate pristine verifier reads the candidate bundle and binds the commit, package versions, update outcomes and diff policy before a third worker runs the install and gates. |
| Package manager could persist the local registry URL | The transport preserves canonical tarball URLs for npm. Synthetic npm and pnpm installs produced portable lockfiles. The verifier withholds nonportable lockfile changes. |
| Immutable GitHub Action pins could become mutable tags | The controller resolves the published tag to a SHA and supplies it to the isolated engine. The verifier requires the verified SHA for an existing immutable pin. |
| Withheld changes and failed attempts were difficult to inspect | Private reports include the actual withheld bundle when available, retained worktree, gates, log paths, denials, retry reasons and recovery command. |
| Model claims and retry scope | The verifier checks the target version at the claimed commit and final SHA. Attempt and decline records are scoped to a repository and exact update key. |

The simplify pass reviewed reuse, quality and efficiency across the phase diff. The controller shares worker provisioning and cleanup, the ledger reuses atomic writes and process locks, and the verifier caches repeated Git object reads. Public fixtures are redacted. Actual Claude captures, Docker identities and gate logs stay private. A native smoke test upgraded picocolors from 1.0.0 to 1.1.1 using real npm inside Docker, verified the installed package in a second checkout, imported the verified commit, and finished with zero fixture workers or worktrees. It used a scripted engine. The real pilot is recorded separately.


## First routine trial and repair

At 09:08 CET on 11 December the live gh-glance trial selected six routine updates from origin/develop at 77a885a18ecd7c5dd4405d71782203be3bd9413e. Its owner session acknowledged the coordination notice before the trial. Run 20261211T080800Z-ee760106-0042-40da-b6ef-4835f54387f2 ended failed(incomplete). The engine ran npm test inside the disposable worker and exceeded the bridge's 120-second command timeout. Timeout teardown removed the worker before a bundle was exported. The engine reported all six updates dropped. No update was independently verified. Measured API-equivalent usage was $0.3299446. The primary checkout retained its original branch, HEAD and status. Remote ref snapshots matched, and a separate ls-remote found zero deps/ branches.

The failed run's recorded worktree and branch remain at the base SHA. They have no candidate changes. The owner is the dependency triage run above. Its explicit finish command can release the recorded resources after inspection. The immutable public Node image remains in the reusable local Docker image cache. All fixture containers and the real trial container were removed.

The repair propagates the repository gate duration to the worker tool and MCP transport and leaves full suites to the independent gate runner (scripts/deps-triage-engine.mjs:55). Unverified model claims are persisted before reading the worker and are labelled separately from validated outcomes. A regression reproduced the incorrect applied outcome on a dirty worktree and passed after the repair. The independent reviewer approved digest bcc53c96862b00548ce1f04e842fd2e1a3d5d995f1c7b121d6a2120e7f9eb1e4. An intermediate ci:fast run caught the new red regression while the repair was in progress; the frozen candidate uses the separate phase-2-timeout-final receipts.

All six gates passed on the frozen timeout repair. The focused run passed 73 tests, the release contracts passed 725 tests, Gitleaks found no leaks, and typecheck, lint and fast CI passed. The owner decision on a second real routine attempt is pending. The proposed stop setting is the unused portion of the original $5 allowance.

### Routine retry and verifier repair

Juan authorized a second attempt from the original routine allowance. Run `20261211T081656Z-160aa6e3-29f3-4f4b-8b27-4dfb54c64fd7` used a $4.670055 CLI stop setting. Claude Max reported $0.3833974 of API-equivalent usage. The two routine attempts used $0.713342 in total. Paid API fallback stayed disabled. The retry produced six update claims and a frozen bundle at commit `3665e3a70789ec3dd423eccf16bee36e7b42580a`.

The first configuration invoked lint and syntax as test selections. The public pilot implements them as `npm run lint` and `node --check index.mjs`. Both documented commands passed against the frozen bundle in a fresh worker. The original gate logs and corrected checks are separate private receipts. The fast suite detected a workflow change with a stale digest in the candidate's native policy. The candidate must stay withheld.

Six doctor assertions also ran without a repository target because the bundle-seeded checkout had no Git origin. Commit `12602ff` gives the isolated checkout its configured repository identity, an HTTPS fetch URL constructed from its slug, and a disabled push URL (scripts/deps-triage-worker.mjs:271). A real worker confirmed its URLs, UID 1000, disabled network and removal. Independent review approved the two-file digest 3ff4174f313231018d6dccf3a0d924b30de60af26979cd2f7f1566c6d7e93df2. All six Sutura gates passed on source digest bee8d912c7a32cbde3683151d4cb9548930a34c03bdf8e7eeb1e47a0d6e35946. The focused run passed 75 tests and release contracts passed 727. The private evidence directory is phase-2-origin-final.

The repaired verifier reran fast and PTY smoke on the same candidate and confirmed the candidate HEAD and clean status afterward. Fast recorded 1,184 passes, one skip and one failure: WF-13 expected workflow blob d8793b677ecb5a5e8130268c874bd2920fcb100d while the policy recorded 16020c40f68fd93ab4bb19838597b40563464123. PTY smoke passed all seven tests. Both recheck workers were removed. The original bundle has SHA-256 8f8ccaaa65fd2cb19f18a4a34e6a27b584eaacfcda8a137b7e1df3c898330be1. Evidence is in the private phase-2/recheck and phase-2/recheck-origin directories.

The retry ended failed(gates) at 10:24 CET. The original run passed package, recovery and efficiency. Lint, syntax, fast and PTY smoke failed on the original setup. Full PTY reached its 60-minute timeout. The corrected rechecks above supplement that receipt. The two corrected gate commands are now in the private configuration. The report lists each update, the engine claims, all eight gate results and usage. All six update keys reached the two-attempt owner threshold. No candidate was offered. The primary checkout retained its branch, HEAD and status. Remote snapshots were identical, with zero deps branches and zero candidate commit matches. The ledger records both retained local worktrees at the base for inspection and explicit finish. All four original retry worker receipts record removal. The private routine-retry directory preserves the bundle, run and gate evidence. Phase 2 completed its real-run and containment criteria with this withheld outcome.

## Phase 3 local implementation on 11 December 2026

Commit `27229ba` adds the major planner (scripts/deps-triage-plan.mjs:28), separate major prompts and citations (scripts/deps-triage-engine.mjs:19), trusted Git tree verification and per-repository batch execution. Every candidate in a pass uses the same integration SHA. Local branches carry the dependency name, target version and run ID. The report names lockfile overlaps and queued updates. A safety halt preserves the completed run and identifies the work it prevented. A verified decline is persisted before its owned checkout is removed. Inventory and subsequent reports show the held version and citation until an explicit retry or a new version.

Independent review approved scoped digest d27702d4f33f5f151188ad7b2be76a68af121435691bc5606f089062092e727f. Review and simplify findings led to corrections for safety-halt reporting, owner marks during cooldown, no-change routine ordering, cleanup crash consistency, budget preflight, stable action pin reuse and redundant report writes. Regression tests reproduced the issues before repair. The final focused suite passed 98 tests, release contracts passed 750, Gitleaks reported zero leaks, and typecheck, lint and fast CI passed. Across the dependency-triage modules, measured line coverage was 90.05%, branch coverage 85.53% and function coverage 90.04%. Final evidence is in the private phase-3-final directory. The private assignment record passed the RPI dispatch validator.

The live major trial 20261211T093421Z-02fe2c5b-78a5-4283-882f-8ce4818d4e78 selected ink 8.0.0, used $0.5106998 API-equivalent on Claude Max, and ended failed(gates). Seven gates passed. Full PTY timed out at 60 minutes. The controller withheld commit 13af5c6867fb5a64a012d73d678374db126eeba3 and retained its bundle for inspection. The worktree and local major branch remain at base 77a885a. All four worker receipts record removal. Primary HEAD, branch, status and remote snapshots match the before-run evidence. No owner migration judgement applies to this failed trial. The local report and diff are preserved under phase-3-final/major-run and phase-3-final/major.diff. The plan explicitly permits a reported failed major attempt at this boundary. Phase 3 is complete.

## Phase 4 local implementation and operational handoff

The local implementation is commit `413d6fa`. All-repository passes hold one ledger lock and save per-repository inventories and progress (scripts/deps-triage-pass.mjs:65). Tracking tests cover fast-forward, rebase, squash, modified integration, stale age, supersession, changed owner branches and interrupted cleanup (scripts/deps-triage-track.mjs:127). The scheduler verifies ownership of its own job and plist before changing either. It requires a matching successful launchd probe before installation. Its status and removal use the active ownership receipt even if the fleet configuration is missing. The runbook is docs/deps-triage.md.

The pilot records the baseline and thresholds once. It attributes spend to the attempted keys in equal shares within each run, includes retries and distinguishes missing measurements from zero. It ties each red-PR disposition to the same candidate's integration evidence. It reports missed inventories and gaps between completed passes. Incomplete evidence can leave a final verdict inconclusive. The 21-day and total allowance checks also run immediately before an engine starts (scripts/deps-triage-pilot.mjs:217 and scripts/deps-triage-run.mjs:114).

Independent review approved the final source digest 5cdad4bd52e29f971992fdfc301024d50fbcbc26161b8d9e3ac63444864dadcc. Use the Phase 1 digest command with docs/deps-triage.md inserted after package.json. Review findings covered stale reports, cleanup visibility, interrupted passes, red-to-green attribution, missing cost and inventory evidence, configuration loss and job ownership. Targeted regressions reproduced those defects before repair. All six final gates passed. There were 139 focused tests, 791 release-contract tests and zero Gitleaks findings. Typecheck, lint and fast CI passed. Across the triage modules, measured coverage was 91.89% of lines, 85.55% of branches and 90.36% of functions. The private evidence directory is phase-4-receipt-final. Schedule fixture tests used an injected launchctl. A separate read-only status check found no installed or loaded job.

The launchd probe, installation, 21-day pilot and first scheduled pass need separate owner authorization. The live trials used the existing Claude Max login. The launcher strips setup-token and API-key environment variables and requires a positively identified Max account. An interactive Max login and a successful probe are the supported recovery here. The proposed setup-token alternative is unverified with this credential boundary. A pilot verdict and an S4 owner judgement require a started pilot.

The private local-integration/original-state archive preserves all 66 state files and their SHA-256 manifest. The three public consumer worktree and branch receipts remain available for owner inspection and explicit finish. All nine worker receipts across the trials record removal, with zero matching containers on the recorded daemon. The pinned reusable Node image remains installed. The owner-authorized local integration supplies the stable path required by the scheduler.

## Phase 5 hosted decision pending

At local implementation closeout, the requested repository scope for a hosted pause had not been confirmed. No hosted variable was changed and no pause decision record was created. The future failed-CI skip observation can only be verified after an authorized pause and an actual failed run. The local commits were held pending push authorization.

## Validation repairs on the local integration branch

The repair starts from `d3a81fc`. The three trial runs consumed $1.2240418 in measured API-equivalent usage. None reached `candidate-ready`. On reinspection, all three trial worktree receipts recorded removal, and the paths and branches were absent. Six historical `needs-owner` marks were still present. The repair preserves those trial results.

| Finding | Disposition |
| --- | --- |
| VAL-01 | Concurrent checkout activity is recorded separately. A failed remote inspection withholds the candidate. A run-attributable remote write triggers the safety halt. |
| VAL-02 | Waiting candidates hold their exact applied update keys. Tracking checks local integration before supersession and waits for remote confirmation to award credit. |
| VAL-03 | The base-control command uses the selected repository's full gate profile and zero engine budget. Pilot enrollment requires a live verified candidate for each repository and saves its provenance. Live qualification remains open. |
| VAL-04 | Docker readiness is checked before worktree creation. Infrastructure failures preserve the retry allowance and retain measured usage. Historical marks require an explicit owner decision. |
| VAL-05 | Unscoped manual passes cover the configured fleet. Only enrolled work within the pilot window uses pilot budgets. Expired pilot records remain reportable. |
| VAL-06 | Recovered interruptions and completions beyond the cutoff can resolve runs that started in the window. Unknown spend remains unknown. Integration credit still uses the fixed window. |
| VAL-07 | A policy hold counts toward the retry limit and, for an update observed on a red PR, the S2 denominator. |
| VAL-08 | The controller preserves the engine result after worker loss, distinguishes unavailable checks from ordinary failures, records completed gates and replaces a dead worker for later checks. |
| VAL-13 | Ledger discovery ignores unrelated filenames while retaining validation of recognized run records. |

The full PTY check stays in the gate list. The pilot, scheduler and hosted pause each retain their existing owner gate. The remaining validation findings are recorded in the private validation report.

## Worker setup after base controls

The first controls consumed zero engine budget and produced no candidate. The public repository passed seven gates and reached the full terminal suite’s 60-minute cutoff. Its private configuration now uses the repository’s two CI selections. The governor selection has 20 minutes and the remaining files have 75 minutes on the two-CPU worker. Both run sequentially.

The owner authorized an opt-in mirror for the ARM64 Prisma schema engine and its checksums and a new round of sequential base controls. Each pnpm install worker provisions the version pinned in the checkout. Two consecutive reserved infrastructure failures now hold a version-specific update for owner review under REV-01. The hold is distinct from the dependency retry limit. No engine run, pilot start, schedule installation or push is part of these controls.

## Offline worker setup on 19 December 2026

This increment of `docs/plans/2026-12-11-deps-triage.md` started at `0baebd9`. A repository can select a prepared local Docker image by full ID. The image is part of the gate profile and applies to preflight, engine execution and verification (scripts/deps-triage-run.mjs:18). Image recipes, source checksums, configuration and run IDs are in the private control evidence for 19 December. The default Node image is still available for repositories that use standard tools.

### Deviations

The existing bridge's 16 MiB response limit rejected legitimate full npm metadata required by pnpm's release-age policy. Four observed responses exceeded that limit. The bridge now allows 32 MiB for full pnpm metadata reads of those four package names (scripts/deps-triage-registry.mjs:98). The per-run byte budget and the limits for abbreviated responses and tarballs still apply.

Across five sequential zero-engine controls, one repository passed all three gates after a correction to asset-directory permissions. The other installed its pinned dependencies, ran its unit tests and bundled its binary for deployment. Its browser suite started eight concurrent workers in the two-CPU container. A repeat with CPU affinity set still reported thread allocation failures. Each control removed its container, worktree and branch. No candidate or pilot was started during these controls.

## Inventory version repair on 20 December 2026

This increment of `docs/plans/2026-12-11-deps-triage.md` started at `a9948c7` on the local branch `fix/triage-stale-dependabot-version`. Dependabot keeps the first proposed version in its `updated-dependencies` metadata after it refreshes a pull request. On 20 December the account had 51 open Dependabot pull requests with 163 metadata entries. In 15 entries the metadata version differed from the version in the commit text. The pull request diff matched the commit text in all 15 and the metadata in none. Three of the 15 were in the public pilot repository.

When no statement confirms the metadata version, the inventory uses the single stated numeric target and derives the update class from the stated change (scripts/deps-triage-inventory.mjs:77). Earlier metadata that recorded a minor update is classified as a major update when the stated change crosses a major version. A title counts as a statement only for a single metadata entry. The public fixture is an extract of the head commit text of gh-glance pull request 194. A target or metadata version in another format keeps the metadata value. The update stays unclassified when the statements name different targets, when the stated change cannot be read, when it would lower a major update, or when the text states a major change for an update the metadata calls routine.

Earlier owner marks stay with the earlier version keys. A refreshed pull request receives a new key, consistent with the rule that a new version is considered separately. A decline or owner hold recorded under an earlier key no longer applies to the refreshed pull request. The change is held on its branch for owner acceptance. No engine run used it.

| Independent review finding | Disposition |
| --- | --- |
| A title or a lower statement could turn a correct major update into a routine one | Repaired. A title applies to a single metadata entry. A stated change never lowers a major update. Regression tests cover both shapes. |
| A stated major change was ignored when a statement confirmed the metadata version | Repaired for statements about the confirmed version. A second target that the metadata does not list keeps the earlier behavior: the listed update keeps its class and the unlisted target has no key. |
| The single-update pattern rescanned the message after a carriage return or Unicode line separator | Repaired. The name and link patterns exclude every line break and statements append to one list. A 360 KB hostile message parses in milliseconds. The existing metadata block pattern is unchanged. |
| A shorter stated version such as 5 replaced a more exact metadata version such as 5.0.1 | Repaired. Versions agree on the components both sides wrote. A shorter contradicting target leaves the update unclassified. |
| An unsettled update keeps the metadata version and update type beside the unclassified class | Accepted. No other module reads the update type. |
