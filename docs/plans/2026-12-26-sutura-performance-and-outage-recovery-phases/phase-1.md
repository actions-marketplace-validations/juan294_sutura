# Phase 1. End the wait for a missing result

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · F3 and the visible failure in F1 · Requires plan approval only.

A visitor who opens either failed December address gets a workflow link and an actionable outcome. A published result still wins. This phase can work with the current demo and requires no dispatcher, Action, release pin or result format change.

## Scope and first failing check

Use the real bundled page with a local HTTP transport and controlled clock. Replay the public metadata for [49765473079](https://github.com/juan294/sutura-demo/actions/runs/49765473079) and [50625615145](https://github.com/juan294/sutura-demo/actions/runs/50625615145). Serve a persistent 404 plus completed failure. Today the loop makes 200 raw reads and 200 lists. Require a terminal explanation within 45 seconds of observed completion on the zero-delay clock and no remaining wakeups. Change only the last raw response to a valid live document. It must replace the waiting view even if the workflow failed.

Own `packages/case-lab/src/client-app.ts:32-61` and `packages/case-lab/src/client-app.ts:114-170` for reads, `packages/case-lab/src/client-app.ts:242-264` for startup, `packages/case-lab/src/render.ts:901-927` for the status and browser guard, `packages/case-lab/src/site.ts:247-258` for a useful no-script message and `packages/case-lab/src/browser.test.ts:117-154` for DOM behavior. Add a local browser check in new `scripts/case-lab-browser.mjs` shared with phases 3 and 4. Use a pinned development-only Playwright dependency at `package.json:50` and its lockfile if needed. No browser dependency in the site or function.

## Read policy

```text
@ watch(id, optionalRunHint, root) -> displayed | paused | stopped
ctx: one active generation per navigation, one outstanding GET per origin
do:
  1. reject invalid ids locally, render the address and start a 50 minute wall deadline
  2. read raw results first, cap decoded JSON at 4 MiB plus one optional final LF, keep the 10 s abort active through the body
  3. on a miss schedule the next raw read and separately request due status with a 10 s total abort
  4. validate a hint by detail or search only dispatches of the exact demo workflow, latest 30
  5. bind one exact title, known case, event, repository, path and positive run id, derive the GitHub URL
  6. recheck all bindings on detail, retain the last good link and retire discovery after binding
  7. on verified completion stop status, check raw at +15 and +45 s, then finish with the observed state
  8. on valid raw render to a detached view, swap once, cancel timers and ignore stale responses
br: no exact match, conflicting matches or a bad hint -> no guessed link or conclusion
br: leaving or hiding the page -> cancel reads and timers, resume once on return within deadline
fail: deadline or exhausted grace -> stop, offer Check again, workflow if known, and recorded cases
```

- Schedule raw every 15 seconds through minute 4, then every 60 seconds. Once completion is known replace that schedule with the grace checks. No overlapping or catch-up burst, including after sleep. Clamp attempts to the remaining wall budget. A stalled status read never blocks raw. A completed workflow alone says nothing about the document.
- Request status at elapsed seconds 0, 30, 90, then every 90 seconds. Allow at most three discovery lists and 36 total API reads in one watch. If the run has aged out, continue raw reads and offer the workflow list. A mismatched URL hint falls back to discovery. Repeated clicks coalesce. A manual check after stop does one fresh read cycle, never another start or a new automatic loop.
- This first phase reads existing IDs without claims. Phase 2 adds an owner lookup for newly claimed requests. Apply the four-read target to the original failed-run control. Count the extra ownership read separately once the new workflow exists.
- On 429 or rate-limited 403 obey the later applicable Retry-After or exhausted-quota reset on that origin. If absent, wait at least a minute and double on repeats to five minutes. Keep this floor on manual checks and visibility changes. Offline hints slow retries. Use one bounded probe after a minute or on return of connectivity, because the browser flag can be wrong. Respect the deadline and origin delays. The [unsigned limit is shared by IP](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). A per-tab budget cannot guarantee availability.
- Show “Workflow failed. No result was available at the last check” only after confirmed failure plus 404. Distinguish cancellation, success with no file, unavailable transport and invalid content. Keep malformed content visible across pending status reads. Explain that Check again only reads this address. Keep keyboard focus, a polite status region and an ordinary link back to recorded cases. With JS disabled give the catalog and workflow list immediately.
- Use `packages/case-lab/src/labels.ts:51-62` for the ID and general links. Preserve a v1 GitHub refusal URL with the narrow comment fragment allowed at `packages/case-lab/src/result.ts:181-203`. It may remain inert under `packages/case-lab/src/render.ts:43-52`. A withheld link must not invalidate the document. Test exactly 4 MiB of canonical JSON with the publisher's single newline and reject a second excess byte (`packages/case-lab/src/result.ts:578-583` and `packages/case-lab/src/cli.ts:310-313`). Check the rendered fields, nested arrays, outcome, expected case when known, live mode, request, presentation links and escaped text before insertion. Catch decoding and rendering failures. A browser display check provides no assurance about the source or hash. Preserve the authoritative validation at `packages/case-lab/src/result.ts:475-535` and `packages/case-lab/src/result.ts:594-605`. Keep Node-only imports out of the bundle.

## Automated acceptance and stop

Run `pnpm --filter @sutura/case-lab test` and, after building, `node scripts/case-lab-browser.mjs`. Use a disposable loopback root and block real external calls. Keep the 21 public v1 results as an input count at the audit revision. Recheck all 21 from [the pinned results tree](https://github.com/juan294/sutura-demo/tree/c2155c777b29c3e9f5edbfdc07edd2ee969dcbb5/results) with bounded reads outside tracked output, covering the oldest and newest releases. Preserve each ID, mode, evidence links and verdict meaning. Exercise all five catalog results and an invalid ID with zero requests. If the historical corpus cannot be verified, record the gap and stop.

| Fault or control | Independent observation |
| --- | --- |
| First raw succeeds, malformed nested case, bad URL, partial body, wrong request, then corrected file | First success costs one GET. Each broken input yields a readable state with a retry. No stuck spinner, active unsafe link or stale status overwrite. |
| First status already failed, file absent | At most one list and three raw GETs on a clean clock. After grace, no polling. The explicit check finds a late file. |
| Status limited for 600 s, suspended tab, reconnect, out-of-order replies | No early status request. Raw can still finish. Only the current navigation changes the page. A late success cancels work. |
| First list identifies an active run, file absent through second 180 | Under the audit's instantaneous 188.282 s model, 13 raw reads, one list and at most three details. At the sampled sizes that is at most 28,852 gzip bytes versus 298,597 for status alone. Assert counts and a fivefold reduction on matched captured responses separately. |
| Long miss and delayed discovery | Exercise two failed searches, holding the first detail, and a title collision. Stop by 50 minutes, show the next step, honor rate limits and never issue a POST. |

Delete the terminal branch in a disposable copy. The first test must detect the extra reads. Run the common gates. Stop for acceptance with request timelines, reader checks and compressed bytes. No human check is needed for these local assertions.
