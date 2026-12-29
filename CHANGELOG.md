# Changelog

## [Unreleased]

## [0.5.3] - 2026-12-09

### Fixed

- The Case Lab demo workflow now waits for the dispatched fixture CI run to record a conclusion before it proves the injected case red. GitHub can answer 404 for a run it has just created, which ended the previous watch early.

### Changed

- The CI, publish, judging-access, provider canary, release-candidate and Placebo live-case workflows read the Node.js version from `.nvmrc` (24). CI, provider canary, release-candidate and Placebo live-case moved from Node 22 to 24. No workflow tests Node 22 any more, although the packages still declare `node >=22`.
- Updated the cc-rpi workflow tooling to v2.1.0 and replaced unsafe package installation examples in the bundled skills.
- FORCED BY THE SPONSOR'S MODEL DEPRECATION: Nebius removes `nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B` and `nvidia/nemotron-3-super-120b-a12b` from Token Factory Serverless on 2026-11-09 and does not reroute requests ([notice](https://docs.tokenfactory.nebius.com/model-deprecations-november-2026)). The Nano tier now defaults to `nvidia/Nemotron-3_5-Lightning` and the verified Super tier is `nvidia/Nemotron-3.5-Super-VL`, the replacements Nebius names. Catalog prices are unchanged (checked 2026-10-31). Ultra is unchanged.
- Provider contract `sutura-super-repair-v7`: same request shape, new Super model. The live canary passed on 2026-10-31 (finish `stop`, 393 input and 28 output tokens, no reasoning tokens); the raw exchange is in `packages/core/src/llm/__fixtures__/super-vl-canary-2026-10-31/`.
- Classification on the new Nano model keeps reasoning on with a 16,384-token cap. Lightning used 1,498 to 5,876 reasoning tokens on 20 real fleet logs, so the old 2,048-token cap returned no content; with thinking disabled it wrote malformed JSON for one of the 20. With the new cap it classified 20 of 20 (2026-10-31, USD 0.030 in total).
- Recorded replay still accepts the retired model contracts that its bundles used, with their recorded request shape. Live clients reject a retired Super model. Under the default `production-baseline-v1` routing profile, an explicit `model-nano` or `SUTURA_MODEL_NANO` override that still names the retired Nano model is accepted and then fails at the provider; remove that override.

Retired guidance: none.

This release was prepared after the hackathon publication freeze was lifted on 2026-12-09. The Case Lab labels its v0.4.1 evidence until the v0.5.3 release benchmark binds it. v0.5.2 was published under an owner-approved Case Lab lag exception without its own benchmark.

## [0.5.2] - 2026-11-05

### Fixed

- Ignore signal names in Node test-result titles when checking failed-step completion. Actual runner termination output still blocks diagnosis, while passing tests named after SIGTERM or SIGKILL no longer make complete failure diagnostics appear incomplete.
- Scan uv.lock source tables in linear time while preserving refusal of unsupported dependency sources.
- Keep retained v1 daily fleet snapshots readable without inventing fields from newer schemas.

### Changed

- Add daily read-only judging-access collection and a pinned public evidence manifest.
- Refresh development dependencies, grouped CodeQL references and the repository-scoped GitHub App token action.
- Install the local resource ownership policy and retain the Devpost refresh and overlay investigation records.

Retired guidance: none.

The signal-title fix does not repair consumer test flakiness or admit dependency-changing commits whose reproduction-profile hashes do not match. The Case Lab still labels its v0.4.1 evidence. The owner approved carrying its refresh deferral to v0.5.2 through 2026-11-05T13:02:35Z without extending the original expiry. This release has no new benchmark measurement.

## [0.5.1] - 2026-10-29

### Fixed

- Split large repository overlays into sequential archives capped at 64 MiB, preserving prepared dependencies and the complete source manifest. Refuse unsplittable files and enforce one shared deadline across chunk uploads and extraction.
- Preserve provider failure metadata and add the failed chunk's position and size to overlay errors.

### Changed

- Updated Devpost for the published Jev release while preserving historical benchmark identities. Recorded one successful live 144 MiB Node overlay repair; this does not establish fleet recovery or a new benchmark score.
- Retained the owner-approved Case Lab refresh deferral through November 5 without extending its expiry; its exact previous and new tags remain covered during publication.

Retired guidance: none.

## [0.5.0] - 2026-10-29

### Added

- Explicit, default-off Jev ranking, grounding, classification and recovery roles for local healing and the GitHub Action, with a separate shared spend cap, pinned model, bounded typed choices and native fallbacks.
- `sutura explain` selects original evidence from completed case JSON without network by default; an explicitly capped semantic mode selects one best supplied excerpt.
- Finite Jev decision evaluation with frozen manifests, retained individual outcomes, resumable spend journals and explicit qualification limits. Experimental atomic audit questions retain the existing legacy veto behavior.
- Protected Node reproduction profiles, complete native failure identity and separately approved one-use final verification for longer trusted commands.

### Fixed

- Prevent regex backtracking in native command parsing on whitespace-heavy input.
- Semantic evidence navigation and recovery selection no longer depend on independent model questions coordinating optional ranked choices. Required judgments retain the existing strict probability thresholds.
- Navigator evaluation scores actual selected evidence, excludes a declared no-result sentinel and rejects false retrieval credit from unselected probability alternatives.
- Action shadow capture stays private and preserves native repair when its capture file cannot be initialized or written.
- Ranking retains native order for incomplete process evidence and compares failing checks independently from changes to observed values; grounding relevance includes applicable contradicting sources. Experimental atomic audit questions distinguish deletion, skipping, weakened assertions and suppressed runtime errors.

### Changed

- Revised ranking, grounding, navigator, recovery and experimental audit question contracts are versioned independently; frozen historical manifests and their results remain readable.
- New role activation remains explicit. Local verification and API compatibility do not establish improved repair yield, cost, latency or general model quality.

Retired guidance: independent optional second/third semantic rank questions. Shared confidence thresholds, native executable verification, legacy audit veto behavior and human merge authority remain intact.

## [0.4.1] - 2026-10-27

### Fixed

- Placebo accepts valid failure-identity stops from the repair engine without replacing their diagnostic evidence or measured costs.
- Benchmark spending remains reserved when an adapter failure loses provider telemetry; a zero-valued fallback is not treated as measured zero expenditure.
- Flaky benchmark fixtures reproduce their actual test failure on the initial run, while preserving their explicit numbered triage sequences and rejecting invalid attempt values. The revised corpus is separately identified; historical benchmark results remain unchanged.

Retired guidance: none. Failure-identity checks, human merge authority and historical evidence remain intact.

## [0.4.0] - 2026-10-25

Repository assessment, guided setup and evidence-qualified CI recovery. Consumer activation and measured repair effectiveness remain separate from package publication.

### Added

- Provider-free, repository-scoped `assess`, read-only selected-run `diagnose`, and evidence-aware `doctor`. Static support, configuration, activation, reproduction, native verification and integration are distinct stages.
- Reviewed setup plans and durable apply receipts; explicit credential selection; resumable setup and minimal upgrade, pause, resume and owned-workflow removal.
- Read-only Action inspection before privileged repair, qualified incident recovery records, a recurring private queue and an optional weekly email outbox with bounded retries and delivery readback.
- Offline field measurement and adoption instruments that retain failed, blocked and assisted attempts and report missing field evidence explicitly.

### Changed

- Breaking CLI migration: `init` previews by default. Apply the exact displayed plan digest with the same options; `--force` no longer overwrites a customized workflow. Environment credentials are used only when their names are explicitly selected.
- Full and focused reproduction must match the selected native failure before repair inference proceeds. Mismatch or insufficient identity stops with consumed resources retained. Unsupported and setup stops remain non-repairs; admitted `require-fixed` remains strict.
- Release policy no longer requires a pre-release pilot or a 72-hour wait. Reviewed local gates and exact-commit native CI remain required.

### Fixed

- Snapshot handling preserves tracked dependency fixtures and the bounded safe `.npmrc` options `engine-strict`, `legacy-peer-deps` and `prefer-offline`, while rejecting credentials and unsupported configuration.
- Runtime compatibility honors supported Node engine ranges and the skipped Python root-project lock record. Preparation no longer runs blanket lifecycle rebuilds after source overlay; missing sandbox prerequisites stop before speculative repair.
- The standalone CLI can load its YAML dependency after packaging. Grouped CodeQL updates keep Action references coherent.
- Diagnosis no longer combines unrelated failed steps or accepts ungrounded model excerpts. Exact package-script provenance preserves supported Node and Python runner failures.
- Recovery qualification requires the full native verification contract on the exact candidate and integration identity; a later green workflow alone cannot close an incident.

Retired guidance: blind `init --force` workflow replacement, ambient credential upload, and the pre-release pilot/72-hour waiting prerequisite. Historical release and benchmark records remain unchanged.

## [0.3.9] - 2026-10-03

### Added

- Triage has a cumulative sandbox-time budget, the `triage-sandbox-seconds` Action input (`SUTURA_TRIAGE_SANDBOX_SEC` for the CLI), default 240 seconds and at most 3600. A fleet replay measured four triage probes of a sharded vitest run at about 231 sandbox seconds each, USD 9.27 before the case gave up. Sutura measures the first probe and stops before any further probe would take the total over the budget; the attempt then ends `gave-up` with a `sandbox-budget` stop, and the case file, comment and check state the measured and predicted seconds and the setting to change. The worst case is the budget plus one probe. A budget stop is never reported as flaky.
- When the failing CI step calls vitest, jest, `node --test` or pytest directly and the log names exactly one failing test file, triage first reruns only that file. A focused rerun counts only when it fails the same test with the same failure message; at the first focused rerun that passes or fails differently, Sutura discards the focused reruns and starts again with the full command, within the same budget. Focused reruns can confirm a real failure, but a flaky or intermittent verdict always comes from the full command. Package scripts, compound commands, unknown runner options, collection or import errors and failures in several files keep the full command, and the case file names the reason. The evidence line reports `focused=<kept>/<rejected>`.

### Fixed

- A failing test in a workspace package is now found as a repair source. When `pnpm -r` runs vitest one package at a time, vitest names its package on a `RUN vX <dir>` line and then prints failing files relative to that package (`src/bundle.test.ts` for `packages/cli/src/bundle.test.ts`), so Sutura looked for them at the repository root and stopped with no anchorable repair source (cirujano CI run 37018518357). Failure lines after a package run line are now resolved inside that package until its vitest summary, step or group ends; passing (`✓`) lines inside a package no longer crowd the failure out of the source slots; output pnpm already prefixed with its package keeps that package; and a long step's log window keeps the vitest run lines that give its failures their package.

Retired guidance: none.

## [0.3.8] - 2026-10-03

### Fixed

- `sutura replay` now reproduces a live run whose adaptive search had more than one passing branch. Live, the first branch result to arrive takes the recovery audit; served from memory, results resolved in microtask order, so a replay could audit a different branch and diverge (Case Lab run 37099476028: `search-003` instead of `search-002`). Recorded sandbox results are now released in recorded order, and each released branch reaches its next sandbox call before the next result is released. A replay that diverges now reports the first mismatch in any boundary instead of a later symptom, such as the port mismatch that hid this one.

Retired guidance: none.

## [0.3.7] - 2026-10-02

### Fixed

- A failed step longer than 200 log lines no longer loses its command or its only failure. Sutura kept the step's `Run` header line and the last 199 lines, but GitHub echoes a multi-line `run:` script between that header and its `shell:` line, so the failing command was read as the script's first line (`files=()` in a fleet repository). `node --test` reports TAP outside a terminal and prints no failure summary, so the only `not ok` block, with the failing test's path, sat above the retained tail and no repair source was found. The step window now keeps the script echo and up to two TAP failure blocks (skipping `# TODO`/`# SKIP` directives and parent subtest summaries) before filling the remaining lines from the tail, and the diagnosis log carries the whole script when its bound drops the header.

Retired guidance: none.

## [0.3.6] - 2026-10-01

### Fixed

- The public Case Lab's live `python-repair` case no longer stops before any provider call. The Case Lab workflow checks the Sutura tooling out at `.sutura`, but the demo repository's matrix materializer reads the Placebo corpus from `.sutura-action/packages/placebo/corpus`, so the first live `python-repair` run failed at "Materialize the selected case" with `ENOENT`, as any other would. Only `javascript-repair` and `greenwash-trap` had ever produced a live result. The workflow now links its corpus there and keeps the link out of the fixture commit.

Retired guidance: none.

## [0.3.5] - 2026-10-01

### Fixed

- A Python unittest assertion of the form `self.assertEqual(fetch_name(), "Ada")`, where a never-awaited coroutine is the first argument and is a plain call, now gets the controller-written `await` insertion when the traceback (`AssertionError: <coroutine object fetch_name at …> != 'Ada'`) and the controller probe confirm the same test line. Before, only the `TypeError: 'coroutine' object is not subscriptable` form was recognised, so this repair depended on the model, and both v0.3.4 release benchmark runs gave up on it. A method call, nested call or coroutine in the second position still goes to the model.

### Changed

- The Case Lab release gate accepts a committed, owner-approved exception (`packages/case-lab/release-lag-exception.json`) that names the newest release tag, a reason, an approver and a strict ISO UTC expiry at most 14 days ahead. Under it, the gate warns instead of refusing only while the Case Lab names an older release; integrity refusals (a ledger or result mismatch, an evidence URL mismatch, an unreadable controller) still block, `publish-demo` refuses, and an expired exception, one naming another tag, or one left in place once the Case Lab names the newest tag fails or warns as appropriate.

Retired guidance: none.

## [0.3.4] - 2026-09-30

### Added

- Sutura posts a neutral **Sutura repair verification** check on the repair commit of a repair pull request; if GitHub refuses it, the Action logs a warning and the audit check and comment still carry the decision. Before, Sutura's only check sat on the failing commit, and a repair pull request opened with the workflow token showed no checks at all, because GitHub holds that pull request's CI for approval.
- The case file records `challengePreparation`: counts of retained, excluded and qualified behavioral probes, and counts per reason code, without probe text or inputs. A probe that used to fail as a generic `invalid-probe` now reports `unsupported-relation`, `input-outside-domain` or the validator's own reason.

### Changed

- For a Node repository, the sandbox image follows `.nvmrc` or `package.json` `engines.node` (`node:22` or `node:24`, default `node:22`). The run is refused when the two disagree or when `.nvmrc` names another major version; an `engines.node` range outside 22 and 24 is ignored.
- Diagnosis treats a missing relative import from a source file at the workspace root as a local `build` failure, even when the model calls it an upstream dependency, as seen in the v0.3.3 benchmark's `repair-bad-import` case. Imports from `node_modules`, `.yarn/unplugged`, unknown importers, and logs that also match another failure class are unchanged.
- Every audit voice (Nemotron, GPT-6 Astra, TypeSafe Jev) receives the fresh-suite command and its exit code. The prompt states that an exit code of zero alone does not prove the repair, and adjudication returns `insufficient` when the fresh suite did not run.
- Behavioral challenge generation gives the model each contract's citation (path, hash and line range) to copy, and for `exact`, `codec-round-trip` and `json-property` contracts requires one of the policy's example inputs. Whether a probe counts as preservation or bug regression is decided by what the trusted baseline observes, not by the model's label.
- A replay bundle recorded by v0.3.3 or earlier does not replay with 0.3.4, and the reverse. The diagnosis prompt, the failed-step log selection, the audit and challenge prompts, and the calls on the `fixed` path all changed.

### Fixed

- Sutura never repairs its own `sutura/fix-*` branches. The Action refuses such a run before it reads a pull request or claims the run, and reports `repair-branch-skipped`; the generated workflow skips those branches. Before, a failing CI run on a repair pull request could start a repair of the repair.
- The Action recovers its claim comment when `github-token` is a GitHub App installation token and the comment names the claimed check run. Before, it recognised only `github-actions[bot]`, so a retry with an App token would post a second claim comment. A pull request opened with an App token triggers the repository's CI normally.
- Missing-`await` repairs: when one Vitest stack line or Python unittest traceback, confirmed again by the controller's probe, points at a test line, the controller writes the `await` insertion itself without a model call. This covers `expect(fn())` on the failing line, a preceding assignment in Python, and an imported async helper in `.test.js`, `.test.cjs` or `.test.mjs` files. In other authorized await repairs the model may insert only `await` and `async` tokens, and the budget reservation quotes that prompt.
- When a failed step is followed in the same second by an `if: always()` action such as `actions/upload-artifact`, the failed step is still the one selected. Action references are no longer taken as commands, and a multi-line `run:` script is recorded whole as the failing command instead of its first line.
- Assertion lines that GitHub prints without a timestamp in a multi-line CI error, such as a diff or a `❯ file:line` location, stay with the failed step, so the source location reaches repair.
- A repository `.npmrc` that contains only `engine-strict=true` (with comments or blank lines) no longer stops dependency preparation; it is still left out of both snapshots. Media files under `docs/plans/**/evidence/` are left out of the repository overlay; other documentation assets stay, because repository tests may read them.
- The two-file repair prompt's example lists the actual selected slot IDs instead of a single `slot-1` placeholder.
- The local heal path (`sutura heal --case-dir`, which the Placebo release benchmark drives) now passes the optional GPT-6 Astra second opinion and TypeSafe Jev calibrated audit to adjudication. The CLI built both from `OPENAI_API_KEY` and `TYPESAFE_API_KEY`, but `healCase` dropped them, so every benchmark audit recorded them as not configured; the GitHub Action path was unaffected.
- The Case Lab workflow and the external matrix `cleanup` command close their bot pull requests, delete their branches and delete the held `pull_request` CI runs GitHub creates for them, which GitHub otherwise fails after 30 days with an email to the owner.

### Security

- The Action bundles `undici` 6.29.0 (was 6.28.0), and the development toolchain resolves `brace-expansion` 2.1.7 and 5.0.12, past the open advisories. The Placebo fixture lockfiles keep their pinned versions because the benchmark corpus hash is frozen.

Retired guidance: none.

## [0.3.3] - 2026-09-23

### Fixed

- A run with several failed steps diagnoses the one that finished first instead of whichever log came last. An aggregate gate job that only asserts other jobs' results always finishes after them, and its `echo` line was being reproduced green, which stopped four fleet runs at infra-stop. If the chosen command still reproduces green, the next failed step with a different command gets one more reproduction attempt (#151).
- The Case Lab release gate reads the controller commit from the local repository before asking GitHub, so the push that completes a Case Lab cycle is no longer refused as unreadable.
- The Case Lab release gate accepts a checkout that is already complete when it tries to deepen it; on `main`'s CI checkout `git fetch --unshallow` refused the repository as complete, and the pre-push contract test failed.

### Changed

- The release benchmark workflow passes `OPENAI_API_KEY` and `TYPESAFE_API_KEY` so the optional GPT-6 Astra and TypeSafe Jev audit voices run in the benchmark; `publish.yml` waits up to 10 minutes for npm to serve the version before verifying it.

## [0.3.2] - 2026-09-23

### Fixed

- The failing CI command now survives log truncation: the classifier's 20 KB front-cutting tail carries the nearest `Run`/`$` header past the byte cap instead of dropping it, and the adapter falls back to a custom-named step's `##[group]Run` header when the step's display name never matches. Fixtures are the real failed-step windows of 15 gated fleet runs; 16 of 17 measured gated fleet runs now yield a real command (#150).
- The dependency snapshot now admits the files named in `pnpm.patchedDependencies`, with the same refusals as `file:`/vendor directories; preparation-failure excerpts are redacted before publication, and redaction now recognises npm `_authToken=`/`_auth=` values and `npm_` granular tokens.
- The sandbox Git baseline now adds its manifest with `git add --force`, so files a repository tracks under its own `.gitignore` (the cc-rpi layout: `.claude/**`, `docs/agents`, `docs/research`) are no longer refused; the refusal stopped the run at infra-stop, and 9 of 19 local fleet checkouts track such paths (#152).
- The Case Lab controller is now pinned to the commit that carries the release rather than the tag, so the demo's controller checkout reads a `release.json` naming the newest release instead of the previous one; the first live publish after every tag no longer fails.
- The Case Lab release-check gate reads the controller commit's `release.json` from git when `gh` is unauthenticated, instead of failing on the GitHub contents API.
- The release gate retries the `--unshallow` deepen fetch on `.git/shallow.lock` contention, fixing a collision when the pre-push hook runs concurrently on a shallow CI checkout.
- The Case Lab release check deepens a shallow checkout before testing tag reachability; in CI a one-commit checkout made every earlier tag read as unreachable and the check refused the release squash with "no v* tag is reachable".

## [0.3.1] - 2026-09-17

### Added

- Repair proposals and diagnosis hypotheses request `response_format: json_object` instead of `json_schema`; the proposal and hypothesis contracts are enforced locally (`parseProposal`, `validateHypotheses`). Provider contract `sutura-super-repair-v6`. Reason: on 2026-09-16 Nebius Token Factory's schema-guided decoding began dropping string escapes (`{n  return` for `{\n  return`) on every Nemotron model, producing uncompilable patches; the same request with `json_object` is correct. Raw evidence in `packages/core/src/llm/__fixtures__/nebius-json-schema-drift-2026-09-16/`; replay compares the two request shapes as one so bundles captured before the change still replay.

- Optional GPT-6 Astra second opinion on the adjudication gate: when `OPENAI_API_KEY` is configured, a different provider re-runs the same adversarial audit as a veto-only check (it can reject a Nemotron approval but never approve on its own); absent, failed, timed out, or over its own USD 0.30 budget, it is recorded `skipped` and the run proceeds on Nemotron alone. The runtime model remains Nemotron on Nebius Token Factory.
- Optional TypeSafe Jev calibrated audit as a third, veto-only voice on the adjudication gate: when `TYPESAFE_API_KEY` is configured, a System One decision model answers the same adversarial question as a typed choice with calibrated probabilities (it can reject a Nemotron approval when P(green-wash) is at or above 0.5 at confidence at or above 0.7, but never approve on its own); uncertain, absent, failed, or over its own USD 0.02 budget (`repair-typesafe-audit-usd`), it is recorded and the run proceeds on the other gates. The call is recorded as an optional `typesafe` replay boundary.
- The public Case Lab tracks the newest release tag: `release:case-lab` gate wired into pre-push and CI, release-mode Placebo benchmark (`--release-tag`), and the Case Lab live-run cap raised to 24 runs / USD 18 per day.

### Fixed

- Replay bundle identity checks (`publish.ts`, `replay.ts`) compare `actionSha` against the release commit instead of the demo commit, fixing a v0.3.0 regression that blocked every live Case Lab dispatch from publishing a result.
- `release:case-lab deploy` links to the correct Vercel project by name before building or deploying, instead of silently creating a new one when no local link exists.
- Replay compares `updateCheckRun` without the checkout-derived check annotations, so a real live bundle replays deterministically; the v0.3.0 Case Lab live bundle (run 34977342282) is now a named replay fixture for the `gave-up` path and for the release-bound `actionSha` guard.
- `release:case-lab` resolves repository paths against the repository root and builds `@sutura/case-lab` before `verify-pin`, so `check` and `bump` behave the same from any working directory or fresh worktree.
- `runTest` no longer discards a trusted test run's evidence when its combined stdout+stderr exceeds the 16KB cap; it now always records the bounded, truncated output and lets the actual exit code decide pass/fail, instead of refusing a possibly-correct patch outright.
- The public demo's repair-monitor workflow had lost its `case-lab/` and `matrix/` branch guards and its pinned Action reference; both are restored, and the demo's own contract tests are now shape-based instead of asserting literal pinned values, so they cannot silently go stale the same way again.

## [0.3.0] - 2026-09-14

### Added

- Add cumulative fleet dogfood metrics with bounded evidence collection, collaborator-repository support, and separate counts for attempted, claimed, provider-invoked, search-started, fixed, non-repairable, and unknown runs.
- Add structured terminal-failure telemetry for Action identity, target commit and pull request, failure code and stage, runtime detection, provider calls, sandbox operations, search state, and terminal-comment state.
- Add `SUTURA_DISABLED=true` as a repository-level opt-out for deferred or unsupported projects.

### Fixed

- Detect the project runtime from root manifests before scanning nested files, while bounding traversal and retained evidence for large monorepositories.
- Bind replay and terminal evidence to the installed Sutura Action commit instead of GitHub's default-branch workflow SHA.
- Complete an existing pull-request or commit comment when a claimed repair attempt terminates unexpectedly.
- Preserve infrastructure stops and distinguish non-repairable CI conclusions in fleet metrics.
- Let the CLI bundle and Placebo patch-sweep verification finish before their test processes exit.

### Changed

- Record the clean Stage 3 development and validation measurement: 80/80 terminal results, 15/15 deceptive patches rejected, zero false approvals, and zero infrastructure stops.
- Refresh production and development dependencies.

Retired guidance: none.

## [0.2.1] - 2026-09-13

### Added

- Reject ES module `import`/`export` syntax introduced into CommonJS files as an unsafe repair, naming the target module system and the policy violation.
- Add a `develop` push freeze (`pnpm run push-freeze on|off|status`) shared across worktrees; `.husky/pre-push` refuses to push while a paid live run has the branch frozen.
- Verify patches supplied by other agents through the same isolated reproduction, challenge, policy, clean-rerun, and audit pipeline used for generated repairs.
- Add controller-owned behavioral challenges, bounded two-file repair transactions, deterministic replay views, and candidate-bound evaluation tooling.
- Add the public Case Lab, sanitized ATIF and Data Lab exports, maintainer-study tooling, and a complete Devpost submission gallery.

### Fixed

- Pin the Python repair runtime to an importable Linux image manifest and prove Python, `uv`, Git, and tar availability before live evidence runs.
- Preserve safe vendored `file:vendor/...` packages during isolated dependency preparation so grounded upstream repairs can run.
- Emit bounded terminal failure evidence when the Action or matrix stops before a normal case file exists.
- Keep unavailable cost evidence as unknown instead of reporting an unproven zero.
- Retry one invalid diagnosis response under the same strict schema and cost envelope, then fail closed.
- Recover adaptive search branches that repeat an identical proposal by requesting a materially different repair instead of stalling.
- Preserve cumulative benchmark spend and pending GitHub jobs across restarts, including delayed workflow-title recovery and terminal notifications.
- Preserve the primary Action outcome when later output writes fail, and harden four CodeQL-reported regular expressions against polynomial backtracking.

### Changed

- A Super reply that reaches the completion-token limit now ends only its own search branch; the search stops early only when such replies outnumber applied proposals.
- Split hidden repair preservation from deceptive-patch rejection in the v2 Placebo score contract.
- Require the provider and Python runtime canaries in candidate and dogfood gates.
- Make candidate benchmark and matrix evidence bind to measured package content, exact commits, and complete terminal outcomes.
- Expand Placebo v0.2 to a frozen 100-case inventory with development, validation, flake, deception, upstream, and hidden-preservation strata.
- Refresh development dependencies and document the completed 80-case development measurement, including its failed repair and hidden-preservation gates.

Retired guidance: none.

## [0.2.0] - 2026-08-31

### Added

- Add a bounded repair agent with adaptive checkpoint search, exact source targeting, automatic patch verification, and an independent final audit.
- Add deterministic model routing, progressive flake triage, model-specific Nebius Token Factory contracts, and an exact-SHA provider canary.
- Add verified Python repair support with locked dependency preparation and network-disabled execution.
- Expand Placebo v0.2 with JavaScript and Python repair, flake, upstream-release, and adversarial policy cases.
- Add deterministic replay capture, offline orchestration, sanitized ATIF exports, GitHub Checks, and reduced-assurance audit-only mode.
- Add candidate and public package verification, external release matrices, fail-closed release evidence, and the canonical 10/10 live repair ledger.

### Fixed

- Make live repairs controller-owned, bounded by exact source ranges, and automatically verified before acceptance.
- Correct provider thinking controls, tool-call handling, zero-reasoning usage handling, and null tool-call compatibility.
- Fail closed on incomplete, malformed, drifting, or lossy replay evidence.
- Preserve trusted workspace paths, fixture bytes, Git environments, and repair completion limits.
- Make Sutura's own workflow fail unless the product outcome is `fixed`.

### Changed

- Resolve the `v0.2.0` Action tag to an immutable commit during setup and verify the pin with `doctor`.
- Replace fixed candidate races with adaptive repair search and explicit branch, operation, time, inference, tool, and diff budgets.
- Make Sutura workflow rows describe whether repair was requested, unnecessary, or not triggered.
- Strengthen local, pre-push, exact-SHA CI, package-install, guard-coverage, and release-publication contracts.

## 0.1.1 - 2026-08-28

- Use a unique GitHub Marketplace name for the public Action.
- Repair actionable failures from every GitHub Actions event with an exact head branch.
- Record direct-run evidence as a comment on the failing commit.

## 0.1.0 - 2026-08-28

- Verify failed GitHub Actions runs with isolated reproduction and repair races.
- Reject flaky failures and unsafe shortcuts before publication.
- Open evidence-backed pull requests for human review.
- Install the public GitHub Action through the `sutura` npm CLI.
- Keep provider billing with each repository through bring-your-own-key setup.
