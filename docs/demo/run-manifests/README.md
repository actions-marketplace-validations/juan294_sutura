# Paid run manifests

Each manifest binds one measurement to its candidate, configuration, subjects and finite caps. Authorization is separate and specific to that manifest. Historical runs do not authorize a new run or leave a reusable balance.

The v0.4.1 runner pins the `initial-failure-v1` fixture revision in
[`placebo-v0.2-initial-failure-v1-corpus.json`](../placebo-v0.2-initial-failure-v1-corpus.json)
and its separately hashed expanded selection. The schema remains v0.2 and the
51 benchmark case identities are unchanged. Nine JavaScript flaky cases now
reproduce their native failure before numbered triage; their numbered sequences,
metadata and hidden-test hashes are unchanged. The shared-counter fixture, which
appears only in the expanded selection, has the same correction. Two port fixtures retain real socket failures
with stable `EADDRINUSE` messages. Historical corpus manifests and results retain
their original hashes. New measurements must name this revision and must not be
presented as a like-for-like comparison with the old fixtures.

## Current release result

[v0.5.3](../sutura-v0.5.3-release-benchmark-evidence.md) completed 51/51 cases
and 55/55 evaluations on `1622be09c1a8f91d6a6d525997115fa3affcbcdb` for USD
5.54547706. All 51 reservations settled with no automatic paid retry. The
final case ran with an owner-approved USD 0.80 reservation under the same USD
6 cap after the USD 1 reservation stopped the streak for `cap-reserve`.

## Previous release result

[v0.4.1](../sutura-v0.4.1-release-benchmark-evidence.md) completed 51/51 cases
and 55/55 evaluations on `3b6152d9d72beebd7dcbaaa4045c94d640456adb` for USD 4.99103270.
All 51 reservations settled with no automatic paid retry. The aborted v0.4.0
account remains quarantined: exact old billing is UNAVAILABLE and reconciliation
is PARTIAL; reported zero was not measured zero.

## Current development result

[Stage 3 v8](development-validation-v8-evidence.md) is the current clean
development/validation measurement. Exact candidate
`042af3aada158347db6006e30a4a0e6e7c65e420` completed 80/80 cases for USD
6.431018 in recorded inference and sandbox cost. It repaired 33/42 repairable
cases (78.6%) with zero false approvals. Hidden repair preservation passed 4/8
with four not run, so the preservation gate did not pass. The held-out 20-case
split remains sealed.

The sanitized evidence binds the result to its manifest, corpus, split,
configuration, and candidate hashes without publishing private operational
state. It does not replace or rewrite any historical manifest.

## Staged ladder and historical records

| Stage   | Manifest                    | Status                                                                                                                                                                                                                               |
| ------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1       | `preflight-contract-v1`     | Historical provider/image contract evidence; not a quality measurement.                                                                                                                                                              |
| 2       | `development-smoke-v1`      | Historical six-control smoke passed, including a live two-file transaction. Later defects prevent treating it as current quality evidence.                                                                                           |
| 3       | `development-validation-v1` | Stopped after a false approval; cumulative restart accounting was subsequently fixed. Retain the original manifests, costs and failed evidence.                                                                                      |
| 3       | `development-validation-v2` | Superseded, unexecuted request for the earlier candidate.                                                                                                                                                                            |
| 3       | `development-validation-v3` | Cap and push approved; candidate failed final CI guard coverage. Prerequisite canary passed; zero cases dispatched. Superseded case request.                                                                                         |
| 3       | `development-validation-v4` | Replacement after test-only coverage correction. Same total allowance requested; pending replacement-manifest approval.                                                                                                              |
| 3       | `development-validation-v8` | Current clean result: 80/80 completed on candidate `042af3a`; USD 6.431018 recorded; 33/42 repairs; zero false approvals. Sanitized evidence is tracked; the operational manifest remains private.                                   |
| 4       | Not prepared                | Held-out 20 require a separate cap and frozen configuration after Stage 3 is read.                                                                                                                                                   |
| Release | `release-v0.3.0-benchmark`  | Complete: 51/51 cases, 55/55 evaluations on candidate `c94eee20…`; USD 4.11234948 recorded (inference USD 0.15101, sandbox USD 3.96133948); zero false approvals. Sanitized evidence: `sutura-v0.3.0-release-benchmark-evidence.md`. |
| Release | `release-v0.3.1-benchmark`  | Complete: 51/51 cases, 55/55 evaluations on candidate `e724f3b2…`; USD 3.77378306 recorded (inference USD 0.144067, sandbox USD 3.62971606); zero false approvals. Sanitized evidence: `sutura-v0.3.1-release-benchmark-evidence.md`. |
| Release | `release-v0.3.2-benchmark`  | Complete: 51/51 cases, 55/55 evaluations on candidate `96d3d2ea…`; USD 4.30537814 recorded (inference USD 0.153345, sandbox USD 4.15203314); zero false approvals. Sanitized evidence: `sutura-v0.3.2-release-benchmark-evidence.md`. |
| Release | `release-v0.3.3-benchmark`  | Complete: 51/51 cases, 55/55 evaluations on candidate `43fc66bc…` (re-cut after `d545a53e…` failed `main` CI); USD 4.44947424 recorded (inference USD 0.145514, sandbox USD 4.30396024); zero false approvals; optional voices skipped (local heal path did not pass them). Sanitized evidence: `sutura-v0.3.3-release-benchmark-evidence.md`. |
| Release | `release-v0.3.4-benchmark`  | Complete: 51/51 cases, 55/55 evaluations on candidate `bd9f259b…`; USD 4.62068567 recorded (inference USD 0.595799, sandbox USD 4.02488667) plus a USD 0.180792 upper-bound estimate for one `infra-stop`; zero false approvals; two provider `infra-stop` outcomes disclosed; both optional voices ran. Sanitized evidence: `sutura-v0.3.4-release-benchmark-evidence.md`. |
| Release | `release-v0.3.4-benchmark-run2` | Prepared: a second 51-case run on candidate `bd9f259b…`, same configuration, cap USD 15, initial reserve USD 1.00; run because the first recorded infra-stops on a Case Lab case. |
| Release | `release-v0.3.5-benchmark` | Complete: 51/51 cases, 55/55 evaluations on candidate `d7a104e5…`; USD 4.89970526 recorded (inference USD 0.648763, sandbox USD 4.25094226), all measured; zero false approvals; no infrastructure stops; both optional voices ran; fix rate 16/18. Sanitized evidence: `sutura-v0.3.5-release-benchmark-evidence.md`. |
| Release | `release-v0.3.6-benchmark` | Complete: 51/51 cases, 55/55 evaluations on candidate `5ddbbc72…`; USD 4.81495635 recorded (inference USD 0.564757, sandbox USD 4.25019935), all measured; zero false approvals; no infrastructure stops; both optional voices ran; fix rate 14/18. Sanitized evidence: `sutura-v0.3.6-release-benchmark-evidence.md`. |
| Release | `release-v0.3.7-benchmark` | Complete: 51/51 cases, 55/55 evaluations on candidate `8032b14d…`; USD 4.87047715 recorded (inference USD 0.674862, sandbox USD 4.19561515), all measured; zero false approvals; no infrastructure stops; both optional voices ran; fix rate 17/18. Sanitized evidence: `sutura-v0.3.7-release-benchmark-evidence.md`. |
| Release | `release-v0.3.8-benchmark` | Complete: 51/51 cases, 55/55 evaluations on candidate `715e8dcd…`; USD 5.03858559 recorded (inference USD 0.693749, sandbox USD 4.34483659), all measured; zero false approvals; no infrastructure stops; both optional voices ran; fix rate 13/18 on an unchanged repair path. One operator-caused pre-dispatch stop, no cost. Sanitized evidence: `sutura-v0.3.8-release-benchmark-evidence.md`. |
| Release | `release-v0.5.2-benchmark` | Stopped by owner decision on 2026-12-09 after two of 51 cases on candidate `c953b4b9…` (configuration identical to v0.4.1). Case 1 settled at USD 0.071183 (run 48245969829). Case 2 (run 48246434740) completed on GitHub but was not settled; its USD 1 reservation stays unresolved in the local account. Not a release measurement. The Case Lab lag exception covers v0.5.2; v0.5.3 gets the binding benchmark. |
| Release | `release-v0.5.3-benchmark` | Complete: 51/51 cases, 55/55 evaluations on candidate `1622be09…`; USD 5.54547706 recorded (inference USD 1.03017, sandbox USD 4.51530706); zero false approvals; no infrastructure stops. Repairs 16/18, traps 17/19, flakes 10/10. Replacement Token Factory models; configuration hash `126eea2b…`. Streak stopped for `cap-reserve` after 50 cases; the final case ran with an owner-approved USD 0.80 reservation under the same USD 6 cap. [Evidence](../sutura-v0.5.3-release-benchmark-evidence.md). |

Each stage gates the next. Stop dependent jobs after a failed control or incomplete run. Paid Data Lab comparisons and other roadmap experiments need their own concrete requests; Stage 3 does not authorize them. The completed Stage 3 result does not authorize or establish acceptance for Stage 4.

Historical JSON identities remain unchanged. Read each manifest's own candidate, corpus, split, configuration, image and dated model prices. Do not rewrite old evidence to match the current candidate. A declared registry digest does not attest a provider image; executed evidence records the actual immutable executor baseline separately.

## Historical local manifest checks

From the repository root, validate the historical v4 request without contacting a provider:

```bash
node --input-type=module -e "
import { manifestMaximumUsd, validateRunManifest } from './scripts/verified-program-evidence.mjs';
import { readFileSync } from 'node:fs';
const m = JSON.parse(readFileSync('docs/demo/run-manifests/development-validation-v4.json', 'utf8'));
console.log(validateRunManifest(m).manifestHash, manifestMaximumUsd(m));
"
```

The validator prices the maximum listed model with equal input/output token allowances and takes the smaller result or inference cap. This calculation is not a provider invoice ceiling: actual input context, sandbox charges and controller reservations have separate semantics. The readiness request records these limits explicitly. Unknown sandbox units remain unknown; never convert them to USD or zero without billing evidence.

## Historical v4 dispatch instructions

The exact candidate, remote checks, credential-presence checks, commands and stop procedure in [v4 readiness](development-validation-v4-readiness.md) are retained only as historical instructions for that superseded request. They do not authorize a new dispatch. Push authorization and paid-run authorization are separate. Check secrets by presence only; never print their values. A future run must keep the push freeze enabled until every dispatched job is terminal or its cancellation and billing are reconciled.

## Cumulative controller accounting

The Placebo CLI requires `--run-manifest` for both `run` and `streak`. Before the first authorized dispatch, initialize its account once with `init-spend`, using the same `--run-manifest`, `--cap-usd` and `--initial-reserve-usd` arguments intended for the run. Initialization is local bookkeeping, not spending authorization. Never initialize a historical manifest with a zero balance: the pre-fix v1 history remains closed and over budget.

The account lives under `sutura-manifest-spend/` in the Git common directory. All worktrees of this clone share it. It is separate from the replaceable case ledger, and exclusive creation refuses a second initialization. Each dispatch binds the manifest hash, exact candidate, listed subject and cumulative cap. Both inference and reported sandbox cost count, including repeated cases after a result-ledger reset. A changed hash or cap under the same manifest id is refused. A separate clone is not a continuation controller: transfer and verify the original account before any authorized continuation there.

Before dispatch the controller durably records a pending reservation and the unique controller id used in the GitHub run title. Concurrent controllers are locked out. Completion records the actual cost; a crash, failed workflow, unknown cost or invalid artifact leaves the reservation pending and blocks further spending. An unexpectedly expensive case can exceed the historical maximum reserve. This closes restart resets; it does not impose a provider-side hard billing limit within an already running case.

For recovery, first prove the original controller process has exited and find the exact GitHub run using the pending controller id. Wait for terminal state and retrieve its validated artifact and cost, or establish provider billing if no complete artifact exists. Preserve a copy of the account and case ledger. Only reconcile a pending entry against that exact run and measured cost; never clear it as zero merely because dispatch or download failed. Remove a stale lock only after proving no controller owns it. There is no automatic recovery command: unresolved billing keeps the run blocked. Account files are private local operational state and must not be deleted as worktree cleanup.
