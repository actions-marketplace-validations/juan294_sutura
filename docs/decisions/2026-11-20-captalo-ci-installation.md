# Captalo CI installation under Sutura routing

Date: 2026-11-20. Status: decided by Sutura CI-routing review; repair monitor not installed (owner decision, 2026-11-21); installed and pushed (Captalo `develop` `5701b5b`); hosted gate passes 13 checks and fails at `ocr-probe`; fix committed locally (`f0eec26`), not pushed.

## Request

The Captalo session asked Sutura to plan GitHub Actions verification for `juan294/captalo`, a Swift 6 macOS app (deployment target macOS 26.0, Xcode project plus three local Swift packages). It has no `.github/workflows/`. Its `AGENTS.md` forbids hosted experimentation and routing changes in the repository.

State read on 2026-11-20 (VERIFIED by `git ls-remote`, `gh api` and source reads in `/Users/juan/code/captalo`):

- Public repository. Default branch `develop` at `207c1a0`; `main` at `30e0dfb`. No rulesets. Actions are enabled with all actions allowed.
- `.rpi/policy.json` lists 15 checks. `rpi-installation` needs `/Users/juan/code/cc-rpi` and stays local. `whitespace` diffs against `30e0dfb`, so the hosted checkout needs full history.
- The local toolchain is `/Applications/Xcode-beta.app`, Xcode 27.0 build `27A5218g` (Xcode 27 beta 3). No other Xcode is installed.
- `Scripts/prepare-fluidaudio` applies `Patches/fluidaudio-v0.18.3-xcode27.patch` because FluidAudio v0.18.3 does not compile with Xcode 27. The patch uses Xcode 27 SDK API (`MutableRawView.mutableBytes`). `CaptaloSpeech` and the app depend on the patched checkout, so they need an Xcode 27 SDK.
- `Models.manifest.json` pins 49 files totalling 95.3 MB, not several hundred MB. Every app build depends on `make prepare`, which runs `Scripts/fetch-models`, so the app builds, `bundle-check`, `offline-test` and `completeness-test` all need the voice files.

Hosted image state (VERIFIED from `actions/runner-images` releases and issue #14404 on 2026-11-20):

- `macos-26` ships Xcode 26.x only. It cannot build the patched FluidAudio.
- `xcode-27` (preview, issue #14404 still open) runs macOS 27.2. Image `20261119.0378` ships one Xcode (WRONG, see the correction below): 27.3 beta, build `27C5020n`, macOS 27.3 SDK, at `/Applications/Xcode_27.3.app`. Xcode 27.0 beta 3 is no longer on the image.
- GitHub documents standard hosted runners, macOS included, as free on public repositories; larger runners (`-xlarge`, `-large`) are always billed. Whether the `xcode-27` preview label is billed as a standard runner is INFERRED from its size class, not confirmed on a pricing page.

## Decision

1. Install a standard `CI` workflow, as for Retrofit ([Retrofit decision](2026-11-19-retrofit-ci-installation.md)). Routing v2 does not apply: Captalo has no cadence policy. Every push and pull request to `develop` or `main` runs the gate; a newer run cancels an older run for the same ref.
2. Run one sequential job on `runs-on: xcode-27` with `DEVELOPER_DIR=/Applications/Xcode_27.3.app/Contents/Developer` (superseded: the workflow pins `/Applications/Xcode_27.2.app`, see the correction below). Never use `xcode-27-xlarge`. The job runs 14 policy checks in policy order; `rpi-installation` stays local. It uses unsigned builds only and needs no secrets.
3. Cache `.local/models` with a key from the hash of `Models.manifest.json`. The 95.3 MB download then runs only when the manifest changes; the hash verification in `Scripts/fetch-models` still runs on every build.
4. Do not install until the local gate passes on the hosted toolchain. Captalo forbids hosted experimentation, and the hosted Xcode (27.3 beta `27C5020n`) differs from the local one (27.0 beta 3 `27A5218g`). The patch targets 27.0 beta 3 SDK API, which can change between betas. Requalify with `DEVELOPER_DIR=<Xcode 27.3 beta>/Contents/Developer make verify`. If it passes, the Captalo session commits the workflow. If it fails, Captalo repairs the source or patch first.
5. The reviewed draft is `captalo-ci/.github/workflows/ci.yml` with `captalo-ci/.github/actionlint.yaml` in this Sutura session's scratchpad. `actionlint` passes with that configuration, which declares the preview label that actionlint does not know.
6. Defer the Sutura repair monitor and branch protection, as for Retrofit. Each needs its own owner authorization.

## Requalification result

Xcode 27.3 beta 1 (`27C5020n`) was installed locally at `/Applications/Xcode_27.3_beta.app` on 2026-11-20. The first gate run on Captalo `99188c6`, in a fresh worktree, passed 13 of 15 checks. The app builds passed, so the FluidAudio patch compiles on the 27.3 SDK. `speech-test-debug` and `speech-test-release` failed with `bundleInvalid`: the speech targets depended only on `vendor`, so in a fresh checkout they ran before `make prepare` fetched `.local/models`. A hosted runner with a cache miss would fail in the same way. Captalo fixed this in `82780e3` on `fix/speech-tests-need-models` (the speech targets now depend on `prepare`, decision D38). Sutura verified the commit diff and the failure lines in the log. The rerun on `82780e3` from a worktree without `.local` passed 15 of 15 (Captalo receipt `.rpi/local/verification-xcode273-82780e3.json`, `passed: true`, read by Sutura). Captalo committed the workflow and actionlint configuration byte-identical to the Sutura draft (`3594e10`, verified by `diff`) and merged into local `develop` `5e72dd9`, five commits ahead of hosted `207c1a0`. The commits after `82780e3` change only the two CI files and `AGENTS.md`.

## Correction after the first hosted run (2026-11-20)

The statement above that the `xcode-27` image ships only Xcode 27.3 beta is wrong. It came from the image release notes, which list only changes. The full image readmes at tags `xcode-27-arm64/20261104.0337` and `xcode-27-arm64/20261119.0378` (VERIFIED) both ship Xcode 27.0 (`27A266a`), 27.1 (`27A9275`, default) and 27.2 (`27B52`, `/Applications/Xcode_27.2.app`), plus xcbeautify 3.2.1. Only `20261119.0378` adds 27.3 beta. The owner authorized the push of Captalo `develop` `e709836`, and Sutura pushed it. Run [44701327882](https://github.com/juan294/captalo/actions/runs/44701327882) received image `20261104.0337` and failed at the Toolchain step with `xcrun: error: missing DEVELOPER_DIR path: /Applications/Xcode_27.3.app/Contents/Developer`. The workflow must pin a released Xcode that every image version in rotation ships: 27.2. Decision 2 and the image-moves consequence below are superseded on this point.

Xcode 27.2 (`27B52`) was installed locally at `/Applications/Xcode_27.2.app`, the runner path. Sutura changed only `DEVELOPER_DIR` in Captalo `cef50cd`. `make verify` passed 15 of 15 on that commit in a fresh worktree (receipt `passed: true`, tree identity `37b7abf6…`, copied to Captalo `.rpi/local/verification-xcode272-cef50cd.json`). The Strix scan passed with no findings. The commit is merged as Captalo `develop` `41cda5e`, whose tree is identical to `cef50cd`. The owner authorized the push in the Captalo session, which pushed `e709836..41cda5e` after a Strix scan with exit 0. Run [44721202345](https://github.com/juan294/captalo/actions/runs/44721202345) runs on `41cda5e`; its Toolchain step passed (VERIFIED by `gh run view` while the run was in progress).

## First full hosted run and test-harness fix (2026-11-20)

Run [44721202345](https://github.com/juan294/captalo/actions/runs/44721202345) on `41cda5e` (Xcode 27.2) failed in one job, `Gate (unsigned)` (VERIFIED by `gh run view`; the `maxQueuedSeconds: 0` lines are in the failed log). Per the Captalo session (INFERRED from its report, not re-read by Sutura): whitespace, test-core, test-speech, both unsigned builds, shell-audit, bundle-check and offline-test passed; `completeness-test` failed with "device change: expected exactly one replayed (audible) unit" and "paced queue bound: maxQueuedSeconds 0 not in (0, 105.0]"; ocr-probe, log-audit and script-test were skipped. The Captalo session verified the cause: the simulated paced probe sink plays at 20x real time, and the runner synthesizes about 3.3x slower than the owner's Mac (long fixture 134350 ms against 41227 ms), so the queue never filled. This is a timing assumption in the Captalo test harness. It is not a routing, workflow or toolchain failure, and `ci.yml` is unchanged.

Captalo fixed it in `cc9af96`, merged as `5701b5b` (notes D39): the paced `ProbeSink` starts its clock after lookahead + 1 buffers are scheduled and plays what it holds after 30 s without a new buffer. Local `make verify` passed 15 of 15 (per the Captalo session). The same push carries the `AGENTS.md` change to Xcode 27.2 (`7360c17`). The owner approved the push in the Captalo session. The Strix scan exited 0 with no findings, using the `claude-fallback` backup engine because the ChatGPT engine refused the scan. The push moved `41cda5e..5701b5b`.

Run [44737348486](https://github.com/juan294/captalo/actions/runs/44737348486) on `5701b5b` failed at `make ocr-probe` (VERIFIED by `gh run view`: steps through `completeness-test` succeeded, `ocr-probe` failed, `log-audit` and `script-test` skipped). `completeness-test` is green on the hosted runner, so the D39 fix works. The log shows the Release probe building and then ending in `captalo-ocr-probe: unknownError`. Per the Captalo session (INFERRED from its report), no fixture printed a result line, so the first Vision `RecognizeDocumentsRequest().perform(on:)` call failed; the same check passes locally (15 of 15 on the same tree). The cause is NOT proven. A plausible cause is that macOS 26 document recognition is unavailable in the hosted VM (for example no Neural Engine), which would be an environment limit and not a Captalo code defect.

`log-audit` and `script-test` have no hosted result yet, because the job stops at the first failing step (`ci.yml` has no `if: always()` on them). Their hosted behavior is unknown.

Decision (owner, relayed by the Captalo session as "tell sutura to do it"): run `ocr-probe` locally only and give `log-audit` and `script-test` a hosted result after an earlier failure. Sutura made the change in Captalo `6a36559`, merged locally as `f0eec26` (`develop` is two commits ahead of `origin/develop` `5701b5b`; nothing pushed). `ocr-probe` is removed from `ci.yml` and stays in `.rpi/policy.json` and local `make verify`. `log-audit` and `script-test` carry `if: ${{ !cancelled() }}`, so they run after an earlier failure and a failure above still fails the job. The `AGENTS.md` bullet now says 13 of the 15 checks run hosted and lists `ocr-probe` as local. `actionlint` (with the repository configuration) and `git diff --check` pass. `make verify` was not rerun: the commit changes only `ci.yml` and `AGENTS.md`. The hosted result of `log-audit` and `script-test` is still unknown until the next push. The push needs the owner's approval in the Captalo session and a Strix scan first.

## Consequences

- Owner-only checks stay local: signed install, Accessibility and Screen Recording grants, real audio output, Rex capture and listening verdicts.
- The image moves with Apple's releases. When GitHub removes Xcode 27.2 from the image, the `DEVELOPER_DIR` path breaks and the job fails at the toolchain step. The fix is a workflow path update to a released Xcode that every image version in rotation ships, plus a local requalification on that build, reported to Sutura. That job failure is not a routing failure.
- Hosted-only risks, none run yet (INFERRED): the runner VM may not expose the Neural Engine, so `offline-test` and `completeness-test` may run Core ML on CPU and run slower; `sandbox-exec` in `offline-test` is assumed to work on the image; the preview label can queue.
- macOS jobs share the account's standard macOS concurrency limit (5 jobs on Free, Pro and Team plans, per GitHub documentation).

## Repair monitor not installed (owner decision, 2026-11-21)

The owner decided not to install the Sutura repair monitor on Captalo for now. On 2026-11-21 Captalo `develop` `f74063d` was green (run list VERIFIED by `gh run list`), and the repository had no `sutura.yml`, Actions variables or Actions secrets (VERIFIED by `gh api`). Captalo is not in `.sutura/fleet-dogfood-config.json`.

Reason: Sutura reproduces failures only for Ubuntu jobs on Node or Python. `packages/core/src/incidents/workflow-assessment.ts:84-85` marks a `macos-` runner as needing native preparation and any runner label other than `ubuntu-latest`, `ubuntu-22.04` or `ubuntu-24.04` as unknown configuration (VERIFIED by source read). Captalo's single job runs on `xcode-27` with Xcode 27.2 and Swift packages, so a monitor run would stop before repair and spend provider calls without a useful result (INFERRED from the source; not run against Captalo).

Reopen this decision if Sutura adds a macOS or Swift runtime.

## Ownership and authority

Adding a standard workflow to a repository with no cadence policy is an ordinary workflow installation, not a routing change. Captalo owns its tree, the requalification and the commit. This decision does not authorize installing Xcode, a push, a repository setting change, the App installation, secrets or branch protection.

## Trigger reduction (owner decision, 2026-11-28)

Request (owner, relayed by the Captalo session `captalo-36`): stop running the hosted gate on every push to `develop`. The owner said Captalo has one user and is at an early stage, and approved cutting hosted runs that are not needed.

Evidence (per the Captalo session, `gh api`, 2026-11-28; not re-measured by Sutura): in November `juan294/captalo` used 571 runner-minutes on 21 `CI` runs (30 to 44 min each), plus 149 min on 9 CodeQL push runs and 32 min on weekly CodeQL and setup. Latest green `CI`: run 46113157982 on `b4c5518`. Sutura VERIFIED with `gh` on 2026-11-28 that all 30 most recent `CI` runs came from `push` events and that the repository has no pull requests, Dependabot ones included. `.github/dependabot.yml` exists (weekly `github-actions` and `swift`).

Decision:

1. `on.push.branches` becomes `[main]`. The `pull_request` trigger is removed. `workflow_dispatch` is added so the Captalo session can run the gate on the exact `develop` commit before it cuts a beta. Each dispatch is a hosted action and needs owner authorization.
2. The job, its checks, the runner, `DEVELOPER_DIR`, the cache and the concurrency group stay unchanged. CodeQL default setup stays unchanged (a repository setting; outside this decision).
3. Local `make verify` on the exact commit stays the gate before every integration push to `develop`.

This is a trigger change to a standard workflow in a repository with no cadence policy. It is not a routing v2 installation. The diff was drafted by Sutura and passes `actionlint` with the repository configuration. The Captalo session commits it, runs `make verify` and Strix, and pushes it with the owner's authorization.

Consequences:

- Hosted-only failures on `develop` (image rotation removing Xcode 27.2, runner timing, `sandbox-exec`) are found only on a dispatch or a push to `main`. Dispatch before a beta to find them before release.
- A Dependabot pull request, if one opens, gets no hosted `CI` run. Verify it locally before merging.
- A push to `main` still runs the gate after the fact; it does not block the push.

Result (2026-11-28): the Captalo session committed the change (`132721c`) and pushed it with the owner's authorization. Remote `develop` is `6caafef` (VERIFIED by `git ls-remote`). The pushed `ci.yml` is byte-identical to the Sutura draft (VERIFIED by `diff`). The only run on `6caafef` is CodeQL 46117346109, which passed; the push did not start a `CI` run (VERIFIED by `gh run list --commit`). Per the Captalo session: `make verify` passed 18 of 18 on `d739e9b`, and Strix found 0 issues.
