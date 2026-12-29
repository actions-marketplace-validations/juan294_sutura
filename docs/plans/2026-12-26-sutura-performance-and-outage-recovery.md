# Sutura performance and outage recovery

**Start with [phase 1](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-1.md).** Give every live request a useful end state first. Two December repairs opened PRs but left no public document. A visitor could wait through 400 reads for a file that never appeared. The first change works against the current site contract.

[Research and measured controls](../research/2026-12-26-sutura-performance-and-outage-recovery.md) · 26 December 2026 · Planning only. All acceptance numbers below are proposed targets unless identified as observations.

## Delivery order

| Phase | Observable result | Acceptance that matters |
| --- | --- | --- |
| [1. Read live results](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-1.md) | Missing publication ends with a workflow link and a read-only retry. | Immediate failed status plus persistent 404 ends after at most four requests in the controlled case. A late valid result wins. |
| [2. Prove and publish](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-2.md) | A new fixed live result has a valid receipt, actual PR checks and a matching replay. | Both December regressions, all five scenarios and duplicate requests exercised locally. Hosted proof remains separate. |
| [3. Recover starts](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-3.md) | The user has the address before sending. A lost reply never triggers another start. | Browser, CLI and function agree on refusal, acceptance and uncertainty. One funded admission per ID under simulated races. |
| [4. Read offline](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-4.md) | Once saved, all recorded cases reopen offline. Mobile pages fit. Analytics cannot hold up live reads. | Real reload and navigation tests, measured widths and matched cold-page medians within 10%. |
| [5. Assess and inspect](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-5.md) | One lock parse per eligible scan and truthful elapsed time. | Target 5× at ten jobs. The 80th inspection request still verifies source identity. |
| [6. Qualify incidents](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-6.md) | Process each history by its incident key, preserving current evidence. | Target 5× at 1,000 sources and 3× at 600, with 12 observations each and equal results. |
| [7. Read local histories](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-7.md) | One receipt scan per inventory and one initial journal copy per evaluation. | Identical holds and evidence, no extra sends and fresh authorization checks. |
| [8. Recover local operations](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-8.md) | A failed batch preflight can retry. Interrupted exports preserve recoverable files. | No duplicate submission. Restore previous bytes after a caught failure or name the recovery files. |

Keep the phases sequential, one integration owner and one acceptance decision at a time. Phase 1 is the smallest independent site correction. Phases 2 and 3 share the public workflow contract. Phase 4 uses the final client bundle. The remaining order prioritizes a user-facing CLI stall, then measured data costs and infrequent recovery paths. These later changes do not depend on a hosted rollout.

## Design limits

**Reuse only evidence with the same identity and meaning.** A request can have a known address and an unknown outcome. A green check belongs to a specific attempt. A parsed lock belongs to exact input bytes. A history grouped for one report cannot silently replace a differently filtered view. Keep the decision at the existing reader.

- The next likely change is a sixth case. Its definition belongs beside the five cases at `packages/case-lab/src/cases.ts:75-133`. Require agreement with dispatch choices, materialization, runtime proof, generated pages and saved routes. Derive the offline set from generated outputs.
- The two stale accounting reads in F2 justify one create-only claim in the existing results branch. F1 justifies a genuine event-specific monitor and a small public evidence file. F4 justifies a bounded static cache because ordinary cached navigation failed offline. No new database, queue service, polling proxy, distributed lock or offline write queue. No schema migration for historical results, journals or local evaluations.
- **F7 stays unchanged.** Even removing all measured preparation time from the 18 repairable rows bounds the aggregate improvement at 2.05×. Equal diff hashes had different verification outcomes. Keep fresh execution at `packages/core/src/heal.ts:739-805` and `packages/core/src/heal.ts:1216-1221`. Revisit only with comparable stage timings and proof of equivalent environment, policy and results.
- **F8 outside phase 8 stays under regression coverage.** Preserve setup reconciliation, doctor fallback, diagnosis, Action claim semantics, typed heal, audit and verify outcomes, offline replay, lexical fallback, provider cancellation, manifest spend and outbox recovery. An unconfirmed tag creation or a lost external matrix or dogfood reply can still need operator reconciliation. These paths lack proof that another write is safe. No generic retry layer, provider changes, CI mode changes or raised limits.
- A 5× result requires the same operation, inputs and correct output at one fifth the time or bytes. The audit measured 6.64× for incident qualification only. The lockfile estimate and status byte model still require candidate evidence. No whole-site, whole-digest or repair speedup is assumed.

## Consumer sweep

Executed against the planning baseline and local demo. Repeat on the actual candidate, including new names. Graph leads were checked against tracked source. The local demo checkout lagged hosted main. The comparison and scope are recorded below.

```sh
git grep -nE 'createCaseLabHandler|createGitHubDispatchClient|parseCaseLabRequest|/api/(health|dispatch)|liveRequestId|enableLiveButtons|startLiveRun|loadLiveResult|pollRun|isRenderableResult|renderPage\(|bundleClient|buildSite\(|publishResult\(|caseVerdict\(|validateCaseLabResult\(|sutura-case-lab-result-v1|links.workflowRun|case-lab.yml|buildPublicationReceipt|checkoutSnapshot' -- '*.ts' '*.js' '*.mjs' '*.yml' ':!**/dist/**'
git grep -nE 'assessRepository\(|assessJobSupport\(|inspectAction\(|createGitHubApi\(|getFailingRun\(|qualifyIncident\(|readIncidentEvidence\(|buildFleetFieldReport\(|readUpdates\(|journal.entries\(|openJevJournal\(|executeQualityStep\(|runEvaluationCommand\(|atifOutputPaths\(' -- '*.ts' '*.mjs' ':!**/dist/**'
git grep -nE 'auditPresentation|renderComment\(|recordingExecutor\(|replayBundle\(' -- 'packages/*/src/*.ts' 'scripts/*.mjs' ':!**/dist/**'
git grep -nE 'verify-pin|publish-demo|release:case-lab (check|bump)' -- '*.ts' '*.mjs' '*.yml' '*.json' ':!**/dist/**' ':!**/fixtures/**'
git -C ../sutura-demo grep -nE 'case-lab|matrix-fixture-ci|workflow_run|pull_request' -- '.github/workflows' 'test' 'scripts'
```

The phase files identify the production writers, readers, failure branches and specific edits. This table includes additional callers, acceptance paths and controls. Keep the interfaces of unchanged consumers covered.

| Contract | Coverage and exclusions |
| --- | --- |
| Page entry, build and modes, phases 1 and 4 | `packages/case-lab/src/client.ts:3-5` starts the same browser code exercised at `packages/case-lab/src/browser.test.ts:73`. Check the real bundle, template and generated files at `packages/case-lab/src/render.test.ts:18`, `packages/case-lab/src/site.test.ts:35` and signed-out checks at `packages/case-lab/src/acceptance.ts:126-155`. Preserve recorded fallback and replay sources at `packages/case-lab/src/replay.ts:107-125` and `packages/case-lab/src/replay.ts:234-271`. |
| Publication and result readers, phases 1 and 2 | Publisher, capture, site, live acceptance, CLI and export barrel (`packages/case-lab/src/index.ts:39-53`). Exercise `packages/case-lab/src/publish.test.ts:42`, `packages/case-lab/src/result.test.ts:45`, `packages/case-lab/src/verdict.test.ts:46`, `packages/case-lab/src/replay.test.ts:63` and `packages/case-lab/src/verification-contract.test.ts:63`. Preserve v1 extraction at `packages/core/src/explain/projection.ts:68`, `packages/core/src/explain/projection.test.ts:28` and `packages/cli/src/explain.test.ts:53`. |
| Demo and release, phase 2 | Include `packages/case-lab/src/pin.test.ts:9`, `packages/action/src/replay-repository.test.ts:16`, `scripts/release-case-lab.test.mjs:666` and `../sutura-demo/test/workflow-contract.test.js:14`. Keep `../sutura-demo/scripts/materialize-case-lab-case.mjs:2`, `../sutura-demo/.github/workflows/matrix-case.yml:196` and `../sutura-demo/.github/workflows/break-matrix.yml:4` compatible. Matrix and general monitor work must not enter the Case Lab monitor. |
| Report compatibility, phase 2 | Exercise live recording at `packages/action/src/main.ts:254` and `packages/action/src/orchestration.e2e.test.ts:620`. Include fixed, refusal, stop and early returns through `packages/core/src/orchestrate.ts:807-887`. Verify case replay at `packages/case-lab/src/replay.ts:168` and CLI at `packages/cli/src/replay.ts:59`. Check `packages/core/src/report/report.test.ts:18`, `packages/core/src/report/audit-status.test.ts:35`, `packages/core/src/replay/bundle.test.ts:19`, `packages/core/src/replay/validate.test.ts:35` and `packages/core/src/replay/replay-orchestrate.captured.test.ts:21`. Keep older fixture helpers at `packages/core/src/replay/complete-bundle.test-helper.ts:153` and `packages/core/src/replay/complete-audit-bundle.test-helper.ts:271` covered. |
| Request and limits, phases 2 and 3 | Health and dispatch call the shared handler (`packages/case-lab/api/health.js:4` and `packages/case-lab/api/dispatch.js:48`). Preserve the export surface at `packages/case-lab/src/index.ts:17-34` and `packages/case-lab/src/index.ts:64-91`. Test the legacy parser, new envelope, CLI, limits and API errors through `packages/case-lab/src/request.test.ts:4`, `packages/case-lab/src/limits.test.ts:26`, `packages/case-lab/src/cli.test.ts:29` and the phase 3 suites. |
| Runtime and inspection, phase 5 | Include `packages/core/src/incidents/assessment.test.ts:29`, `packages/cli/src/assess.test.ts:22`, `packages/cli/src/setup.test.ts:15`, `packages/cli/src/doctor.test.ts:46` and `packages/cli/src/doctor-reachability.test.ts:6`. The inspection-only reuse must leave `packages/action/src/main.ts:211`, `packages/action/src/verify-execution.ts:61` and ordinary repair reads unchanged. Cover `packages/action/src/octokit.test.ts:12`, `packages/action/src/github.test.ts:63` and `packages/action/src/orchestration.e2e.test.ts:318`. |
| Captured source and adapter controls, phase 5 | Retain `packages/core/src/__fixtures__/captured/captured-live-run.test-helper.ts:87`, `packages/core/src/github/adapter.captured.test.ts:117`, `packages/core/src/github/adapter.window.test.ts:24`, `packages/core/src/github/fleet-gated.captured.test.ts:61` and `packages/core/src/orchestrate.test.ts:152`. No change to captured facts or repair authority. |
| Fleet and histories, phases 6 and 7 | Cover the collector at `scripts/fleet-dogfood-metrics.mjs:372-410`, projections at `scripts/fleet-digest-worker.mjs:95-100`, related suites in each phase and `scripts/fleet-native-verification.test.mjs:103`. Verify inventory display at `scripts/deps-triage.mjs:26-47` and fresh run decisions at `scripts/deps-triage-run.test.mjs:152`. Jev sidecars and comparisons at `scripts/jev-decisions-eval.mjs:125-131` must retain their exact provenance. |
| Batch and export, phase 8 | Both provider branches and the CLI entry appear in phase 8. Keep the legacy experiment independent. The similarly named pollers at `scripts/external-matrix-live.mjs:439` and `scripts/placebo-live.mjs:672` have separate spend and recovery semantics. Preserve `scripts/placebo-live.test.mjs:706` and `scripts/placebo-poll.test.mjs:3`. |

## Stuck states and recovery

Prove both the stop and the exit through the visible reader. Treat unavailable evidence as unknown.

| Who and state | What the person sees and how it ends |
| --- | --- |
| Visitor, no health or disabled | Recorded cases remain. Check connection retries health only. A successful enabled read restores eligible buttons. Disabled stays disabled. |
| Visitor or CLI, refusal or unknown start | Refusal shows the cause and any delay. Unknown shows the preallocated link and a warning before a different start. Reopen or check by ID. Test reload, dropped response and late acceptance. |
| Viewer, offline, limited, malformed, missing or expired result | Preserve the address, last confirmed link, specific reason and a read-only retry. Test a valid late document, cancellation, deadline and return online. Saved pages remain labeled. |
| Controller, conflicting claim, failed monitor, unavailable proof or cleanup | No second spend or approval. Keep the request, exact known PRs and failed stage in the summary. Inspect the bound run and evidence. Reconcile ownership before any separately authorized cleanup. |
| CLI user, time or identity limit | Explain the incomplete scan, changed source or missing contract. Repeat the read on complete inputs. Setup, inspection and doctor cannot promote partial evidence. |
| Fleet operator, incomplete scan, busy lock or damaged history | Keep the prior snapshot, report incomplete coverage or busy state, retry after the owner exits. Preserve corrupt files and rebuild into a distinct generation. Test a healthy follow-up. Delivery uncertainty retains the original outbox key and bounded policy at `scripts/fleet-digest-email.mjs:125-184`. |
| Evaluator, active hold, pending spend or absent provider receipt | Show the run or manifest identity. Reconcile a known ID by read or retain the unresolved record. Test restart without resubmission. Never infer that a missing receipt means no spend. |
| Exporter, rollback incomplete | Name affected outputs and surviving backups. Verify originals, regenerate to a fresh stem and compare before replacement. Reproduce the cleanup and mixed-file failures. |

## Review and acceptance

I checked the independent review against source and the original recordings. These decisions are reflected in the phase files.

| ID | Decision and reason |
| --- | --- |
| R1 | Accept. A serial group alone cannot choose the funded monitor. The controller must verify a failing test after successful setup and name one monitor attempt in the existing claim before provider use. |
| R2 | Accept. Two successful dispatches can return different GitHub run IDs for one request. A canceled duplicate cannot overrule the verified claim owner. Keep direct status reads and check ownership on conflict or terminal absence. |
| R3 | Accept. A 404 shows what was available at read time. Preserve that distinction, v1 comment fragments and the single trailing newline at the JSON byte limit. |
| R4 | Accept. Historical capture through a missing result cannot work. I retrieved both original replay artifacts by ID, reproduced the failures offline and isolated the Node declaration and Python report differences. See the [phase 2 controls](2026-12-26-sutura-performance-and-outage-recovery-phases/phase-2.md#replay-evidence-verified-during-planning). |
| R5 | Reject changing executor order to make reports match. A controlled permutation changed cancellation and cost. Preserve execution and version the presentation for future recordings. |
| R6 | Separate the local bump check from the hosted byte comparison. The real CLI reproduced the premature refusal on a disposable candidate. Keep both checks at their proper stages. |

### Local checks

1. Recheck branches and instructions. Work from the accepted local integration tip in an isolated worktree or temporary branch. For demo changes use a separate isolated candidate based on verified demo main. Never use an inherited database, user's output directory, live registry or production token. Record owned temporary paths, browser processes and loopback ports before use. Verify ownership and release them at the end.
2. Run the stated failing test and preservation control first. Use real project modules with disposable files and controlled external boundaries. Product guards need captured real evidence. Pin provider doubles to observed contracts and state any unverified behavior. Repair with the minimum code, obtain independent review, fix findings, simplify and retest. For each promised behavior demonstrate a plausible wrong edit fails on an isolated copy, then restore and rerun. Keep the failing assertion and green output.
3. Execute each phase's checks and the common commands below sequentially. Run each required gate, record each exit and fail on any failure. Register added Node suites in `package.json:31`. Browser and benchmark scripts are explicit local checks. Give build, install or sandbox tests at least 30 seconds. Rebuild and commit the tracked Action bundle in the same commit as any core or Action source change per `.claude/rules/ci-parity.md:11-15`.
4. Use matched base and candidate builds on the same host and runtime. Hold workload and provider responses constant. Retain all paired samples, run counts, output digests and units. Compare medians. A no-regression control permits up to 10% time increase for noise. If a target is missed, retain the miss and investigate. Do not silently relax the threshold, change workloads or add infrastructure to hit a ratio.
5. Record the candidate SHA, tested inputs, results, regressions, review dispositions and resource cleanup in the phase note. Integrate accepted work locally through one owner and repeat gates invalidated by integration. Stop after each phase for acceptance. No working branch publication or PR.

```sh
pnpm run typecheck
pnpm run lint
pnpm run build
pnpm run test
pnpm run test:release-contracts
pnpm run verify:bundle
```

### Separate release gate

Local acceptance never activates a workflow. A later authorized release must verify release evidence, CLI version, exact Action tag and controller commit containing the matching release data, then set the controller pin in a subsequent commit. See `scripts/release-case-lab.mjs:177-196`, `scripts/release-case-lab.mjs:256-286` and `packages/case-lab/src/cli.ts:182-213`. The release helper publishes the Case Lab workflow only (`scripts/release-case-lab.mjs:378-405`). For this coordinated change, verify and release demo CI, workflow and matching contract tests together under the demo repository procedure. Check actual remote bytes, CI on the exact commit and `verify-pin --tag` before acceptance. Before exposing new starts, verify the compatible demo and claim guard, then the dispatcher and site. Keep old readers compatible through rollback.

Before any separately authorized integration push, inspect triggers, run the required frozen-candidate review against the actual destination, run `pnpm run ci:local` for core and preserve `pnpm run ci:fast` on push. Follow each repository's release rules. No preview, trigger, rerun, credential, mode, switch, protected tag or production change is part of this plan approval.

Only with separate publication and spend approval, freeze integration during paid verification under the repository procedure. Check a fresh JS, Python and flaky request in sequence, stop on the first failure and record the real workflow, receipt where applicable, PR checks, replay, public bytes, scenario expectation and reopened result. Verify other cases before claiming hosted coverage for them. The old 18/18 acceptance and simulated transports cannot prove this. On a regression stop starts through the authorized switch procedure, keep all claims and evidence, reconcile active work, and restore the last compatible site and workflow pair only under release authority.

## Handoff

- **Scope.** Plan for F1 through F8. No implementation or release approved. Planning checkout `~/code/sutura` on `develop` at `2c5d54a02636df758cb6c2148860c9ffc3e8c6fd`. Measured code `94db1988e257138623be9179f22e4e2120c2bf7c`. The difference is the audit. The optional `.rpi/project/rpi-plan.md` overlay was absent. No declared override applied.
- **Demo.** Local main `f4755320b86704fcc25c2248cabed7a64f280278` lagged [hosted main](https://github.com/juan294/sutura-demo/tree/e4cf6b6d6a58b46a3351c9e3c6d3d1523c0cfaf1). Seven compared files matched, including the Case Lab, CI, matrix fixture and general monitor workflows, Case Lab contract suite, Case Lab materializer and package manifest. Recheck both tips and the full diff before implementation. Preserve independent worktrees and unrelated research.
- **Review scope.** Two independent read-only passes each used one slot, five minutes, no owned files, network or services. One traced live publication and replay, the other traced history and recovery. Each ended with cited findings and counterexamples. I checked both reports against source. A third reviewer used one read-only slot for up to five minutes, with no writes, network or services, to challenge all eight drafts and trace phases 1 through 3 in depth. The reviewer delivered four objections (R1 through R4). R5 and R6 came from follow-up experiments. Planning uses Node 24.24.0 and pnpm 11.22.0. The baseline workspace typecheck and lint passed across six packages. Graph queries and source scans were read-only. The offline replay probes ran on disposable copies with recorded execution. All scratch directories were released. No application candidate or new service was created. Candidate gates, real event delivery and hosted performance remain unverified. Next decision is approval to implement phase 1 locally.
