# Phase 3. Recover the address after a lost start

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · F2 · Requires phase 2's duplicate check before exposing caller-supplied IDs.

A visitor or CLI user knows the recovery URL before the only POST. Reopening it performs reads. A transport failure can leave the outcome unknown. No automated retry starts a second repair.

## Reproduce first

At the transport boundary, record the upstream write, then lose the reply. Repeat with the whole browser reply dropped and with a truncated 202. Today the handler can report no run, the browser loses the URL and the CLI can exit 0. Require one upstream POST, a recoverable address already visible before it and an unknown state on each interrupted response. A valid 202 must still navigate to the corresponding result and an explicit upstream 422 must remain a refusal. Exercise a legacy one-field client and the old server parser first.

## Request and readers

- Keep `packages/case-lab/src/request.ts:24-54` as the strict one-case selector. At its transport boundary accept either exactly `{caseId}` or exactly `{caseId, requestId}`. Validate the entire 256 byte envelope, pass only the selection to the existing parser and reject all other keys. The old server refuses the extra field before writing. A silently ignored header could lose the recovery identity during rollback. Preserve the 1 KiB wrapper, no-store, CORS allowlist and fixed repository, ref and case set. Clients cannot specify commands, limits, tokens or endpoints.
- Use the existing `cl-` format at `packages/case-lab/src/dispatcher.ts:120-124`. Generate once per explicit click with the current millisecond and four random bytes from Web Crypto or Node crypto. Accept new IDs only within five minutes of server time. Show a clock correction message before any dispatch on skew. Keep older IDs readable indefinitely. A public ID is a locator. It grants no permissions. The durable first claim in phase 2 decides ownership.
- Own `packages/case-lab/src/client-app.ts:64-108`, `packages/case-lab/src/render.ts:654-655` and `packages/case-lab/src/cli.ts:215-226`. Before POST show a copyable result link. Save the pending case and ID in the index URL fragment with history replacement so reload works without storage. On reload or Back, offer to check the existing address or explicitly start a different run. Never submit from the URL. If history fails, require the visible address to be saved before proceeding or leave Start disabled with the reason. CLI prints the address on stderr before sending. Keep successful stdout machine-readable. Explain the public ID in Privacy and `packages/case-lab/README.md:48-65`.
- Own `packages/case-lab/api/dispatch.js:3-48`, `packages/case-lab/api/_handler.js:16-28` and `packages/case-lab/api/_handler.js:37-55`, `packages/case-lab/src/dispatcher.ts:139-227` and `packages/case-lab/src/github.ts:89-146`. Start one 12 second deadline on entry within the 15 second function limit (`packages/case-lab/vercel.json:8-11`). It covers body, queue, accounting, dispatch and body consumption. A client gets 20 seconds including its own response body. These are proposed budgets. They cannot bound platform startup or an already transmitted write.

```text
@ start(case, optionalId, deadline) -> accepted | refused | unknown
do:
  1. bound and validate input, check switch before I/O, retain legacy server generation if no id
  2. wait on the existing instance queue within the deadline, mark expired work inert before returning
  3. recheck budget, get dispatches, cap decoded stream at 2 MiB, validate count, completeness and timestamps
  4. for a matching prior id return its existing address only if case and identity agree, otherwise report conflict
  5. apply all existing limits, stop if expired, set submitted immediately before the single upstream POST
  6. request run details, classify the response, retain the id through all catches and finally release the queue
br: before submission -> explicit no-start reason, preserve Retry-After for limits
br: definitive upstream rejection -> refusal, no retry inside this request
br: acknowledged dispatch -> 202 with id, case, live mode, derived path and optional verified workflow_run_id
fail: post-send disconnect, timeout, 5xx or inconclusive body -> unknown with same address, no second POST
```

- Expire queue entries without releasing a still-running predecessor. Use one signal through stream completion, clear timers and listeners on every exit. Abort obsolete GETs. Test a stalled incoming body, a late queued callback and a 125 ms body on a 15 ms test budget. Preserve warm environment re-evaluation and `packages/case-lab/src/limits.ts:71-86`. A stale list may admit two workflow dispatches. Only one can claim the same ID before provider use. Distinct clicks are distinct requests.
- Ask for `return_run_details: true` under the [pinned GitHub API](https://docs.github.com/en/rest/actions/workflows?apiVersion=2022-11-28#create-a-workflow-dispatch-event). Validate the 200 run ID and repository URLs. An empty 204 can use phase 1 discovery. Keep the stable result address, pass a verified `workflow_run_id` as an optional hint, never `run_number` and verify it by detail. Never treat a hint as authority. An accepted run can still be canceled.
- Use a single browser-safe reply parser for site and CLI. Require 202 with matching case, request ID, mode and exact path. Derive URLs locally. Treat broken success, mismatched echoes and opaque errors as unknown. Give a clear “Start unconfirmed. Check this address before starting again” message and a nonzero CLI exit. An explicit refusal returns the buttons after any cooldown. Lock all start buttons during submission and while an unresolved request is displayed. The user can deliberately dismiss it. Preserve the recorded links. A reload, online event or health check cannot trigger a POST.

## Automated acceptance and stop

Run `pnpm --filter @sutura/case-lab test` and `node scripts/case-lab-browser.mjs` after the build. Extend `packages/case-lab/src/dispatcher.test.ts:171-238`, `packages/case-lab/src/github.test.ts:79-112`, `packages/case-lab/src/browser.test.ts:202-278` and the CLI and request suites in the master. Exercise the built API wrappers, a real HTTP stream and local simulated GitHub. Include 0 and 1,025 byte input, oversize decoded responses, malformed times, delayed headers, absent quota, 429 with 120 s delay, two simultaneous handlers with empty lists and lost responses before and after the write. Count all downstream writes. Disabled and preflight failure require zero. Double click in one page requires one. Two stale handlers using the same ID may produce two dispatches but only one funded admission, including after parent failure. Test changed case and replay of an old ID. An acknowledged response with a usable run ID needs zero discovery lists. A 204 or unknown response uses discovery. Add a version marker to the new recovery address so the reader applies phase 2 ownership checks, even after a reload. Test a canceled duplicate with a different GitHub ID. It cannot replace the winning parent's status or authorize a new start.

Restore the old unconditional no-start catch or remove the queue expiry check on a disposable copy. The appropriate fault test must fail. Run the common gates. Stop with actual request counts, CLI exits, browser history and one surviving claim. No manual start or real token is needed.
