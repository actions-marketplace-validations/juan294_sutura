# Retrofit CI installation under Sutura routing

Date: 2026-11-19. Status: decided by Sutura CI-routing review; `CI` installed and live since Retrofit `develop` `777d2c5` (2026-11-19). The repair monitor is NOT installed: the owner cancelled it on 2026-11-21 (see the last sections). Retrofit is not in `.sutura/fleet-dogfood-config.json` and is not to be added.

## Request

The Retrofit session asked Sutura to plan CI for `juan294/retrofit`, which has no `.github/workflows/`. Source: Retrofit local `develop` `91e5e82` and handoff `docs/development/ci-handoff.md`. The owner asked for CI/CD on 2026-11-19 because gh-glance shows nothing for this repository.

State read on 2026-11-19 (VERIFIED by `git ls-remote`, `gh repo view` and `gh api`):

- Public repository. Default branch `develop`. Hosted `develop` is `924d209` and hosted `main` is `e6cc1f3`. Local `develop` is 8 commits ahead of hosted `develop`. The handoff names `17b19e2` as `origin/develop`; that commit is an ancestor of `924d209`, two commits behind it.
- No rulesets, no Actions variables, no Actions secrets. Actions are enabled with all actions allowed.
- `.rpi/policy.json` lists 15 checks. `rpi-installation` needs `/Users/juan/code/cc-rpi` and stays local. `whitespace` diffs against the fixed commit `a26865a`, so the hosted checkout needs full history.
- `tools/gate-db.mjs` builds its lock path from `os.homedir()`, so the macOS-looking path is an ordinary directory on Linux (VERIFIED by source read, line 47; not run on Linux).

## Decision

1. Install a standard `CI` workflow. Do not install routing v2. [Automatic CI routing](../ci-routing.md) is an opt-in installation for repositories with an existing cadence policy, and Retrofit has none. Standard-CI repositories need no mode migration. Every push and pull request to `develop` or `main` runs the full gate. Retrofit is public, so standard hosted runners do not bill minutes (INFERRED from GitHub's public-repository policy; not measured).
2. Name the workflow `CI`. The fleet's Sutura repair monitor triggers on `workflow_run` of `CI`, so a later monitor installation needs no workflow rename.
3. Use two jobs. `Gate` runs the 14 hosted checks in policy order with `fetch-depth: 0`. The policy runs `db-tests` between `coverage` and `build`; this order moves it to `Database`, which runs `pnpm test:db` with Docker and the Supabase CLI. The other 13 checks keep their policy order. Use the fleet's current action majors (`actions/checkout@v7`, `actions/setup-node@v7`, `pnpm/action-setup@v6.0.10`, `supabase/setup-cli@v3`), not the older versions in the handoff proposal.
4. The reviewed draft is `retrofit-ci/.github/workflows/ci.yml` in this session's scratchpad. `actionlint` passes on it. The Retrofit session commits it in Retrofit as `ci: add hosted gate workflow`.
5. Defer the Sutura repair monitor (`sutura.yml`). It needs the Sutura GitHub App installed on the repository and five Actions variables and secrets (`SUTURA_APP_CLIENT_ID`, `SUTURA_APP_PRIVATE_KEY`, `NEBIUS_API_KEY`, `CONTREE_TOKEN`, `CONTREE_PROJECT`). Those are credential and setting changes with their own authorization. Retrofit is not in `.sutura/fleet-dogfood-config.json`; adding it is part of that later step.
6. Defer branch protection. A required-check ruleset is a repository setting change and waits until the hosted gate has a green run.

## Consequences

- The first hosted push also publishes the 8 unpushed local `develop` commits. Before it, run `bash /Users/juan/code/archy/scripts/strix-scan.sh /Users/juan/code/retrofit` on the frozen candidate and follow its exit code.
- No Vercel project exists, so the push cannot create a Preview. `vercel.json` already disables Git deployments for `develop` and `sutura/*`.
- Hosted-only risks, none run yet: `test:perf` thresholds on runners 3 to 5 times slower than the local machine; `test:e2e` with `retries: 0`; the `Database` job on Linux Docker. A failure there goes to Sutura with the run URL; repair the test or job, not the routing.
- gh-glance shows Retrofit runs after the first push (INFERRED; not checked against gh-glance source).

## Installation result (updated 2026-11-21)

The Retrofit session pushed `777d2c5` to `develop` on 2026-11-19, and run [44585550096](https://github.com/juan294/retrofit/actions/runs/44585550096) passed. On 2026-11-21 the `CI` workflow was active and had 15 runs on `develop` and `main`: 13 passed and 2 failed (VERIFIED by `gh run list` and `gh api .../actions/workflows`). The repository still has no rulesets, Actions variables or Actions secrets (VERIFIED by `gh api`).

The two failures are runs [44878346461](https://github.com/juan294/retrofit/actions/runs/44878346461) (`develop` `b65dc64`) and [44878348270](https://github.com/juan294/retrofit/actions/runs/44878348270) (`main` `1085331`). Both fail one test in `Run pnpm test:e2e`: `e2e/phone-width.spec.ts:12`, "/bot fits a 390 px phone screen without sideways scrolling", with `expected: 0, received: 5` (VERIFIED from the failed log). The previous `develop` run on `fce5b59` passed. The range `fce5b59..b65dc64` adds the test (`36e43df`) and a phone-wrap UI fix (`8a6644c`). This is a Retrofit application defect, not a workflow or routing failure; Retrofit repairs it.

## Repair monitor (proposed 2026-11-21, cancelled the same day)

In the Sutura session the owner first approved installing the Sutura repair monitor on Retrofit after the phone-width failure was fixed. Retrofit is a TypeScript and pnpm repository, which the Linux repair sandbox can reproduce. The planned installation had four parts:

1. Add `juan294/retrofit` to the Sutura GitHub App installation (repository setting change, approved).
2. Set the Actions variables `SUTURA_APP_CLIENT_ID` and `CONTREE_PROJECT` and the secrets `SUTURA_APP_PRIVATE_KEY`, `NEBIUS_API_KEY` and `CONTREE_TOKEN`. The owner holds the values.
3. Retrofit commits `.github/workflows/sutura.yml`, byte-identical to the fleet monitor in `juan294/termplex` (pins `juan294/sutura@c953b4b947c7c3c7fffbbedbcd6d0f55daf16bf9`, v0.5.2), and pushes it after a green local gate and a Strix scan.
4. Add `retrofit` to `.sutura/fleet-dogfood-config.json` with its activation evidence after the first monitor run. Sutura is under the publication lockdown until 2026-12-23, so this stays a local Sutura commit.

Repair coverage (VERIFIED by reading `packages/core/src/incidents/workflow-assessment.ts:65` and `:84-85` against Retrofit `ci.yml`): the `Gate` job uses `ubuntu-latest`, Node 24 and only allow-listed actions, so Sutura can assess it for repair. The `Database` job uses `supabase/setup-cli@v3`, which is not on the allow-list, so Sutura marks it as unknown configuration and does not repair it.

Progress on 2026-11-21 (all reversed later the same day, see the cancellation below): steps 1 and 2 were done. `juan294/retrofit` is in the Sutura Fleet Repair installation (`170481342`, 19 repositories after save, VERIFIED by reloading the settings page). The two variables are copied from termplex and match by hash. `NEBIUS_API_KEY` comes from the local Sutura `.env`. `CONTREE_TOKEN` comes from the local ConTree profile and is the same value as the Nebius key (equal SHA-256), as in the [ConTree activation record](../research/2026-08-27-contree-activation.md). No earlier App private key was on disk, so the owner approved a new App key (`2026-11-21`; the October key stays valid for the other repositories). It was set as `SUTURA_APP_PRIVATE_KEY`, then the downloaded file was deleted. A JWT signed with the new key minted a token scoped to `juan294/retrofit` with `actions: read`, `checks: write`, `contents: write` and `pull_requests: write` (HTTP 201; token not printed). Retrofit committed the monitor locally as `ee3e4fd` on `ci/sutura-monitor`; it was never pushed.

Strix review (2026-11-21): the scan of Retrofit `2035d12` exited 2 on `sutura.yml`. HIGH: no fork or event guard in the job `if`. MEDIUM: an App token with `contents: write` and no branch protection. LOW: workflow-level `GITHUB_TOKEN` write scopes. Sutura source facts (VERIFIED by source read): the repair job runs only on a failed `CI` run; the pinned action refuses fork pull requests before it reads logs or calls the LLM (`orchestrate.ts:711`, `adapter.ts:286-287`); repairs go to `sutura/fix-*` pull requests (`orchestrate.ts:297`, `adapter.ts:482`). In the Sutura session the owner declined a hardened variant and branch protection ("I'm done hardening for no reason my projects"). An earlier version of this record (`45091aa`) turned that into "the owner accepted all three findings and keeps the byte-identical fleet file". That was wrong: in the Retrofit session the owner declined to push the unguarded file twice.

Cancellation (owner decision in the Retrofit session, about 17:40 UTC on 2026-11-21, relayed by that session): shown that no guarded version exists, the owner chose "Delete branch, remove access". Removal state, VERIFIED by Sutura at the time of this correction:

- `juan294/retrofit` has no Actions variables or secrets (`gh api .../actions/variables` and `.../actions/secrets` return empty), and only the `CI` workflow is present.
- Retrofit has only the `develop` and `main` branches on GitHub, and the local `ci/sutura-monitor` branch no longer exists.
- The Sutura Fleet Repair installation `170481342` shows 18 repositories without `juan294/retrofit` (settings page reloaded).
- The App key created on 2026-11-21 (`SHA256:YWNNjC7/CKmjkUDesgsGTyY1jynDVCg0N6VgjLGq5x8=`) was deleted from the App with the owner's confirmation on 2026-11-21. After a reload the App lists one key, the October key (`SHA256:AZ1Tk6L…`), which serves the other 18 repositories.

A monitor can return to Retrofit only as a new proposal with its own Strix run and owner decision.

## Ownership and authority

Adding a standard workflow to a repository with no cadence policy is an ordinary workflow installation, not a routing change. Retrofit owns its tree and commits the file. This decision does not authorize a push, the App installation, secrets, variables or branch protection. Each needs the owner's authorization.
