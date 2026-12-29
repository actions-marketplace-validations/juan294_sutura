# Phase 4. Read recorded cases on a weak or absent network

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · F4 · Requires the final start and result behavior from phases 1 through 3.

After the site confirms the recorded pages are saved, a visitor can reopen the catalog, read any of the five cases, About and Privacy and use native disclosures offline. The live shell can display the saved address and reconnect. A first visit still requires a network. No cached content can enable a live start.

## First failures and owners

Use the real Chromium check from phase 1 with cache enabled, the audited headers and network disabled after a successful index and Python visit. Today reload and a new Privacy tab fail. Require both to open after installation. As a control, retain readable HTML and native keyboard disclosures with scripting off and an ordinary online cold load without a service worker. Also reproduce the 625 px document on 320 and 390 px phones and the extra 1,200 ms delay to the first live read when only Insights stalls.

- Own `packages/case-lab/src/site.ts:148-166` and `packages/case-lab/src/site.ts:191-281`. Minify the browser build. Generate one small worker from the final static file list at the configured site root. The root and content digest select its cache. Write the worker after the assets. Keep output deterministic for identical input bytes. Keep the existing server's JS MIME handling at `packages/case-lab/src/serve.ts:8-16`.
- Own `packages/case-lab/src/render.ts:539-558`, `packages/case-lab/src/render.ts:585-607` and `packages/case-lab/src/client-app.ts:208-264`. Put the deferred app ahead of Insights. Keep consent defaults ahead of tracking code. Preserve analytics choices, no GA or Clarity on live pages, canonical and noindex rules, sitemap and verification. Start the page's health or result read before background installation. Register from static case pages too, including a direct first visit and builds with no trackers. Use a tiny registration entry when that avoids loading the entire app.
- At `packages/case-lab/assets/case-lab.css:60-74` and `packages/case-lab/assets/case-lab.css:443-479` allow diagnosis and recovery list items, their grid children and long hashes to shrink and wrap. Retain the full copyable value, table scroll areas, readable details and accessible focus. Never suppress overflow on the document to pass the test.
- At `packages/case-lab/src/client-app.ts:64-83` attach the click handler once. On failed health show “Check connection” and the recorded link. Retry a read on return online or explicit click, coalesce requests and apply the phase 3 pending and cooldown rules. A fresh disabled reply disables previously enabled buttons. On live result reconnect, resume phase 1 reads only.

## Small offline contract

```text
@ install(root, buildDigest, allowlist) -> ready | prior build | online only
do:
  1. after critical reads begin and the page loads, register the scoped worker on supported secure origins
  2. fill a new cache with the eight public HTML pages, generic result shell, JS, CSS and favicon
  3. require complete same-origin 200 responses of the expected type and digest before declaring it ready
  4. let existing tabs finish on their build, activate the replacement and retire only older owned caches for this root
  5. serve the active matched static set, use the generic shell for result navigation, retain the original browser URL
  6. show saved release and save time for cached pages, refresh registration on a later online visit
br: GET outside the exact root allowlist, API, raw file, status, analytics or any write -> bypass
fail: partial install -> discard only the failed set, keep prior working build, report its actual availability
fail: missing entry or eviction -> fetch normally if reachable, withdraw the saved indicator if incomplete
```

Use [the service worker lifecycle](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API/Using_Service_Workers) and browser Cache Storage. A plain HTTP cache failed the reload test. Use one fixed cache key for the generic shell. Exclude live IDs, query strings, response data, drafts, credentials and analytics from saved requests. Do not ignore arbitrary query strings to match assets. Describe essential offline storage separately from consent at `packages/case-lab/src/render.ts:654-655` and in `packages/case-lab/README.md:185-212`. Update the banner at `packages/case-lab/src/client-app.ts:208-239` so it does not promise zero storage. If offline installation fails, keep online reading and explain “Pages could not be saved. Reconnect and reload.” A fully evicted browser may show its own error offline. Do not promise recovery until an online visit completes installation. No background sync, general proxy, offline provider execution or result archive.

## Automated acceptance and stop

Run `pnpm --filter @sutura/case-lab test` and `node scripts/case-lab-browser.mjs` after the build. Extend `packages/case-lab/src/site.test.ts:66-133`, `packages/case-lab/src/site.test.ts:193-245` and `packages/case-lab/src/browser.test.ts:289-352`. Check behavior of the minified bytes, signed-out HEAD and GET, no-store API and noindex result. The CSS check at `packages/case-lab/src/acceptance.ts:149-157` and `acceptance --offline` cannot establish these browser outcomes.

| Test | Acceptance |
| --- | --- |
| Root and nested build, replay and recorded modes, no trackers, declined, granted or storage denied | Correct links and labels, offline refresh and new tab for each saved page. No POST on load, offline click or reconnect. No request outside the allowlist found in Cache Storage. |
| Two tabs during update, refused install, one wrong digest, quota, cleared origin and disabled worker | Keep a coherent prior set when available. New build takes over after old tabs close. If installation fails, no new ready claim. Online navigation and reinstallation recover. Test rollback to older bytes with a new worker or a scoped retirement worker. |
| Recorded and live Python, all cases and status states at 320, 390, 768 and 1,280 px | Document scroll width at most viewport width with details closed and open. All links and controls reachable. Confine any table overflow to its container. |
| Health or raw GET while Insights is held for 1,200 ms | Three alternating pairs per page. Median additional start delay at most 150 ms. One restored health response enables all eligible starts. Repeated online events produce one POST per deliberate click. |
| Cold page under audit throttling | Five alternating fresh-context pairs per page against audit code, 390 × 844, 400 ms latency, 50,000 B/s down, 20,000 B/s up, 4× CPU slowdown, gzip, cache disabled, matched stubs. Measure index paint, first enabled button, recorded Python paint and load. Each median at most 1.10 times its matched control. Audit medians were 1,012, 2,042, 984 and 1,637 ms respectively. |

Measure the compressed application and full background save separately. Compare the same compressor, analytics and input bytes. Remove worker installation in a disposable copy to prove the offline test fails. Run the common gates. Stop with request traces, cache inventory, timings and widths. The visual check is limited to human judgment of legibility and focus at the narrowest size. Automation measures width and operation. Record browser versions and avoid extending Chromium results to untested browsers.
