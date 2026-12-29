# Archy Gazetteer e2e spec: full-route CI placement

Date: 2026-11-18. Status: decided by Sutura CI-routing review; implementation pending in Archy.

## Request

The Archy session asked how the new Playwright spec `apps/web/e2e/gazetteer.spec.ts` should run in CI. Source: `juan294/archy` develop `15b7982` (fix commit `edb4549`, Archy plan `docs/plans/2026-11-18-gazetteer-demo-fixes.md`, item X2). The spec has 18 cases across the `desktop` and `phone` Playwright projects and takes about 60 s locally against `next dev`. It needs no database or credentials. It uses fixed waits of up to 12 s. Archy requested full verification for changes under `apps/web/app/gazetteer/**` and `apps/web/lib/gazetteer/**`.

## Decision

1. Run the spec in the existing full-route `contract` job in Archy `.github/workflows/ci.yml`. Add a separate step after `Start web app` (line 254 at `15b7982`) and next to the owner-journey step (line 266). The new step runs against the production build that the job already serves on port 3003:

   ```sh
   E2E_BASE_URL=http://localhost:3003 pnpm --filter @archy/web exec playwright test gazetteer.spec --project=desktop --project=phone
   ```

   The job already installs Playwright Chromium (line 212) and builds the web app (line 252). A separate step keeps a Gazetteer failure distinct from the owner-journey release evidence.

2. Keep the spec out of the fast lane. Its fixed waits make it unsuitable for bounded owner checks.

3. Do not add path-scoped full selection. Routing v2 ([automatic CI routing](../ci-routing.md)) selects fast or full by change class and event identity, not by application path. An ordinary owner push that changes only Gazetteer application files therefore routes fast. A path trigger for one spec would be a routing contract change, and this single spec does not justify one.

## Consequences

- The spec runs on every full route: the nightly cadence (`ci-nightly.yml` calls `ci.yml` with `cadence_nightly: true`, cron `17 3 * * *`), `main` and production PRs, release-intent pushes, non-owner and bot PRs, and workflow, action and dependency changes.
- An owner fast push that changes Gazetteer files gets CI coverage from the next nightly run, up to about 24 h later. Until then the local gate in the Archy plan is the only check. It stays mandatory for those changes.
- Expected added cost is about 1 to 3 minutes per full `contract` run (inferred: 60 s locally, and CI runners are 3 to 5 times slower, minus `next dev` compile time). This is not measured.
- Flake risk: the fixed waits can fail on slow runners. `playwright.config.ts` allows 1 retry when `CI` is set. A flake in `contract` blocks production PRs. If one occurs, replace the affected fixed waits with state-based waits. Report the run URL to Sutura. Do not change `CI_CADENCE_MODE` or switch lean/legacy modes.
- The line that hides the `next dev` overlay badge has no effect against the production build, as Archy reported.

## Ownership and authority

Adding a test step to an existing job is an ordinary workflow edit, not a routing change. Archy implements it. Because it changes a workflow, the change routes full automatically. This decision does not authorize a push, a repository setting change or a branch-protection change. Each Archy push follows its own owner authorization.

## Out of scope

`inbox.spec.ts`, `library-evidence.spec.ts` and `mobile-navigation.spec.ts` are also absent from Archy workflows at `15b7982` (verified by `grep` of `.github/workflows`). This decision does not cover them.
