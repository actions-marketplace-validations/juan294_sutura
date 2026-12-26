# Sutura performance and recovery during network outages

**Research question.** Where does a user wait, what survives a lost connection, and which measurements support a 5× to 10× improvement in an existing operation?

The two most recent live runs created repair pull requests but published no results. On 20 December, the [Python workflow](https://github.com/juan294/sutura-demo/actions/runs/50625615145) created [PR 80](https://github.com/juan294/sutura-demo/pull/80). The Action then failed its publication check. The site publisher rejected the resulting error code. When I simulated that completed failure and missing file in Chromium, the result page made 400 requests before it stopped waiting. Reconnecting cannot recover a document that was never written (F1, F3).

**One local operation exceeded 5× in a controlled comparison.** Grouping observations by incident before qualification reduced median time from 950 to 143 ms with equal output (6.64×). The other large ratios describe a model of repeated lockfile parsing and the size of status responses. No measurement established a 5× gain for a page, a repair or the whole system.

**Offline capability is limited.** A loaded recorded case remained readable and interactive. Refresh and navigation failed without a connection. A saved live URL allowed reads to resume when the document existed. Losing the response to a start request could leave the user without that URL even after the upstream service accepted the work. Complete local replay bundles have a different recovery path and can run offline.

## Evidence and bounds

Research date 26 December 2026, Europe/Madrid (CET). Source baseline [juan294/sutura](https://github.com/juan294/sutura/tree/94db1988e257138623be9179f22e4e2120c2bf7c), primary worktree `~/code/sutura`, `develop` at `94db1988e257138623be9179f22e4e2120c2bf7c`. The local `origin/develop` ref matched. All source references use that commit unless a different revision is given. Public observations are snapshots. Local experiments used isolated inputs and no live writes.

| ID | Operation and evidence | What the number establishes |
| --- | --- | --- |
| [F1](#f1-how-a-repair-can-finish-without-a-result) | Return a live result. Two recent failed runs created PRs but left no public result. | A completion failure. No latency gain can be assigned. |
| [F2](#f2-starting-a-live-run-across-a-disconnect) | Start work. Locally dropped an accepted POST response and replayed stale accounting reads. | A negative message can hide an unknown outcome. Repeating the request can create another ID. |
| [F3](#f3-waiting-for-and-reopening-a-live-result) | Track work. Measured response sizes and simulated a missing result in Chromium. | A 13-read model uses 15.6% of the original status bytes (6.42× ratio). The request count stays the same. |
| [F4](#f4-reading-the-site-with-a-slow-or-missing-connection) | Read the site. Throttled median first paint 1.012 s, first enabled button 2.042 s. | A delayed script postponed both live reads. Minification alone saved 16.9% of compressed JS in a separate control. |
| [F5](#f5-local-data-stores-and-repeated-work) | Qualify 1,000 incidents with 12 observations each. Seven paired trials. | 6.64× measured for qualification including grouping. At 600 incidents the ratio was 4.40×. |
| [F6](#f6-local-assessment-and-remote-inspection) | Assess workflows. Ten comparable jobs triggered ten parses of one lockfile and took 10.36 times as long as one job. | The profile supports an 8.44× model under ideal assumptions. No equivalent faster assessment was timed. |
| [F7](#f7-what-dominates-historical-repair-time) | Prepare 55 historical evaluations. The interval from trace start through preparation occupied 60.53% of summed row time. | Removing that whole interval would cap the aggregate improvement at 2.53× with the remainder unchanged. For repairable cases the bound is 2.05×. |
| [F8](#f8-other-supported-operations-during-disruption) | Resume collection, evaluation and provider operations. Source traces and injected failures. | Recovery depends on the last durable receipt. One simulated read failure blocked a retry before any batch submission. |

## F1. How a repair can finish without a result

### Hosted observations

Between 07:41 and 07:46 CET, [health](https://sutura-case-lab.vercel.app/api/health) returned HTTP 200, `enabled: true` and v0.5.3. It reads configuration and does no GitHub work (`packages/case-lab/src/dispatcher.ts:148-155`). Hosted acceptance passed 18 of 18 checks, including six public link checks and the [9 December Python result](https://raw.githubusercontent.com/juan294/sutura-demo/case-lab-results/results/cl-1796818662035-fa860f22.json). The [run](https://github.com/juan294/sutura-demo/actions/runs/48300091139) succeeded with `refused` and `matchesExpectation: false`. Acceptance checks an existing document, its identity and workflow link. It does not start a new repair or require that result to meet the scenario expectation (`packages/case-lab/src/acceptance.ts:298-324`). Its `--offline` flag suppresses link checks. It does not test a browser outage (`packages/case-lab/src/cli.ts:163-178`).

I joined the [workflow history](https://api.github.com/repos/juan294/sutura-demo/actions/workflows/case-lab.yml/runs?per_page=100) to the [complete results tree](https://github.com/juan294/sutura-demo/tree/c2155c777b29c3e9f5edbfdc07edd2ee969dcbb5/results) by request ID, case and workflow URL. The API reported 33 runs with distinct IDs from 4 September to 20 December. All 21 successful runs had a file. None of the 12 failed runs did. All 21 files use the supported v1 result schema. The oldest observed release was v0.2.0. All files passed the current Node validator, browser guard and body renderer. Seventeen met expectations. The four misses had outcomes `fixed`, `infra-stop`, `gave-up` and `refused`. Only one stored result identified v0.5.3. This mixed history cannot estimate current availability or explain all twelve failures.

For the 21 matches, median time from GitHub `created_at` to document `createdAt` was 188.282 s (104.115 to 330.672 s). The second timestamp comes from the runner before commit, push or a browser read (`packages/case-lab/src/publish.ts:96-98`). This measures time to assembly across two clocks. It excludes failed runs. I discarded workflow `updated_at` as a finish time because it was over 90 days after creation on 15 older rows.

### The two most recent runs

Both used [the demo workflow at e4cf6b6](https://github.com/juan294/sutura-demo/blob/e4cf6b6d6a58b46a3351c9e3c6d3d1523c0cfaf1/.github/workflows/case-lab.yml#L212). I compared the whole file byte for byte with the local copy. The pins in `packages/case-lab/demo/case-lab.yml:32-47` select controller `cbe0e33db1f8d845ff4ed7570a4e2ac7b49f6522` and Action `1622be09c1a8f91d6a6d525997115fa3affcbcdb`. I checked the pinned code and the receipt guard in the shipped Action (`packages/action/dist/index.cjs:617` at the pin). The deployed controller's Case Lab source matched the research baseline.

| Public run and request | Action step | Effects observed in jobs, logs and GitHub |
| --- | ---: | --- |
| [16 Dec, JavaScript](https://github.com/juan294/sutura-demo/actions/runs/49765473079), `cl-1797413721123-56706d0a` | 154 s | [Source CI](https://github.com/juan294/sutura-demo/actions/runs/49765593465), [PR 78](https://github.com/juan294/sutura-demo/pull/78). Replay exchange 1 expected `node:24` and saw `node:22`. |
| [20 Dec, Python](https://github.com/juan294/sutura-demo/actions/runs/50625615145), `cl-1797769967564-c5336c9b` | 140 s | [Source CI](https://github.com/juan294/sutura-demo/actions/runs/50625702344), [PR 80](https://github.com/juan294/sutura-demo/pull/80). Replay exchange 21 differed in the report body. |

Both PRs were closed without merge at inspection. Both raw result URLs returned 404. The logs and source give a narrower explanation than a network timeout.

1. The workflow serializes runs in one group, checks the switch and UTC cap, injects a failure, and requires a recorded CI failure. It can watch and check the conclusion 12 times with five-second sleeps. The watch itself takes time. The job limit is 45 minutes (`packages/case-lab/demo/case-lab.yml:32-81`, `packages/case-lab/demo/case-lab.yml:180-199`).
2. The Action can publish a branch and PR before producing its final receipt (`packages/core/src/orchestrate.ts:1028-1064`, `packages/action/src/main.ts:222-224`). On `fixed`, a monitor started by `workflow_dispatch` requires authenticated authority. The demo supplies no verification packet. The Action passes explicit authority only when that verification exists (`packages/case-lab/demo/case-lab.yml:9`, `packages/case-lab/demo/case-lab.yml:212-226`, `packages/action/src/main.ts:124-125`, `packages/action/src/main.ts:288-299`, `packages/action/src/publication.ts:13-44`).
3. Both logs reported `Publication receipt dispatch requires authenticated live authority`. The error path emitted `monitor-failed` (`packages/action/src/main.ts:330-335`). The guard is tested (`packages/action/src/publication.test.ts:60`). The Action and later replay steps allow the job to continue on error. Replay download has its own 12 attempts (`packages/case-lab/demo/case-lab.yml:212-215`, `packages/case-lab/demo/case-lab.yml:382-386`, `packages/case-lab/demo/case-lab.yml:407-427`).
4. Both publishers received that exact nonempty outcome and exited 2 before commit and upload. The publisher normalizes the outcome before checking replay. Locally `monitor-failed` threw, an empty outcome became `infra-stop` and `refused` passed. The separate replay errors do not explain this rejection (`packages/case-lab/src/cli.ts:276-325`, `packages/case-lab/src/publish.ts:36-39`, `packages/case-lab/src/publish.ts:58-75`).

**Native CI and cleanup.** The observer checks links and treats a non-fixed outcome as inapplicable to native CI. For a fixed repair it first checks the PR identity. A Python fixture then returns `python-fixture-has-no-pr-ci-contract`. The Node path looks for a matching PR run, uses a 290 s polling deadline with five-second sleeps and verifies every job. A failed GitHub read makes proof unavailable. The final gate requires native success for every fixed output and follows the document commit. These are conditional paths in the source. Neither failed publication reached that final gate (`packages/case-lab/demo/case-lab.yml:267-331`, `packages/case-lab/demo/case-lab.yml:450-488`).

Authenticated dispatch also adds a provenance suffix to the repair branch. The demo observer, evidence collector and cleanup select the unsuffixed branch. Cleanup can close both PRs and say the request was recorded even when publication failed (`packages/core/src/orchestrate.ts:735-737`, `packages/core/src/orchestrate.ts:1033-1049`, `packages/action/src/publication.ts:41-46`, `packages/case-lab/demo/case-lab.yml:284`, `packages/case-lab/demo/case-lab.yml:388`, `packages/case-lab/demo/case-lab.yml:490-514`).

A workflow conclusion, a published document, a verified fix and a merged PR are separate facts. The receipt check dates to `94dab7e` on 27 October. The later watch retry in `210fcf0` on 24 November addresses delayed CI visibility earlier in the sequence (`packages/action/src/publication.ts:13-44`, `packages/case-lab/demo/case-lab.yml:185-198`).

## F2. Starting a live run across a disconnect

The API wrapper bounds the body at 1 KiB. The parser accepts up to 256 bytes with exactly one known `caseId`. A cached handler serializes accounting and dispatch while its configuration and instance remain the same (`packages/case-lab/api/dispatch.js:3-48`, `packages/case-lab/src/request.ts:4-7`, `packages/case-lab/src/request.ts:24-54`, `packages/case-lab/api/_handler.js:16-28`, `packages/case-lab/src/dispatcher.ts:139-145`).

The handler reads one page of up to 100 runs from the past day, applies the enabled flag, one concurrent run, four per rolling hour and 24 per UTC day. The daily calculation uses an estimate of USD 0.75 per run and a stop at USD 18. These are configuration values. Actual spending was outside the observation (`packages/case-lab/src/limits.ts:15-21`, `packages/case-lab/src/limits.ts:73-85`, `packages/case-lab/src/dispatcher.ts:179-227`, `packages/case-lab/src/github.ts:117-146`).

I called the real handler and GitHub client with a local fetch substitute. Each valid request selected `python-repair`. The substitute recorded each POST before returning or dropping the reply. A separate Chromium test exercised the served client (`packages/case-lab/src/client-app.ts:64-108`).

| Injected condition | Observed outcome and recovery |
| --- | --- |
| Health request lost | Recorded links remained. A synthetic `online` event produced no retry and zero enabled buttons. Reload with health restored enabled all five. |
| Disabled configuration, valid POST | One accounting GET then HTTP 503. With an enabled handler a rejected GET or malformed JSON returned 502. A body stream lost after headers returned 500, `dispatcher unavailable`. All three read errors occurred before any POST. |
| Concurrency refusal with 120 s retry delay | The browser showed two minutes, kept the recorded option and enabled the clicked button again. |
| Upstream recorded the POST and the reply was lost | HTTP 502, `dispatch failed; no run was started`, no request ID. The test recorded one accepted write. Losing the browser response also left no URL and enabled the button again. |
| Two concurrent requests to one handler | If the next read included the queued run, responses were 202 and 429. If both reads returned empty lists, both were 202 with distinct IDs. |
| Acknowledged request with a valid ID | The browser navigated to `/result/?id=…`. A saved address can restart the read independently of the original tab. |

The browser sends only the case. The server generates an ID after accounting. The queue controls execution order on one instance. The workflow group controls job execution. Neither establishes that the second request is the same user intent as the first. The serialization test exposes a queued run immediately. The failed-dispatch test simulates an explicit 422. My dropped response and stale reads differ on precisely those assumptions (`packages/case-lab/src/dispatcher.test.ts:171-190`, `packages/case-lab/src/dispatcher.test.ts:199-213`). A body stream failure escapes the GitHub error conversion and reaches the catch-all handler (`packages/case-lab/api/_handler.js:37-55`, `packages/case-lab/src/github.ts:104-129`). The simulated loss identifies an ambiguous write. It supplies no production duplicate count. [HTTP semantics, RFC 9110 section 9.2.2](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) distinguishes retrying a read from repeating an operation whose effect is unknown.

**The dispatch CLI handles an incomplete success differently from the site.** I injected HTTP 202 containing just an opening brace. The CLI printed `202 {` and exited 0 without a request ID. A broken 202 body stream exited 1. In the browser a valid ID is required for navigation. An invalid 202 body falls into the refusal path. No new request is sent automatically (`packages/case-lab/src/cli.ts:215-226`, `packages/case-lab/src/cli.ts:321-327`, `packages/case-lab/src/client-app.ts:85-108`).

**Time limits.** Read-only Vercel inspection reported two production Node 24 functions, both with 15 s limits, consistent with `packages/case-lab/vercel.json:4-11`. The queue, GET, response body and POST share that function lifetime. Each GitHub fetch has its own 15 s timer, cleared on receipt of headers. The 2 MiB response check follows `text()` (`packages/case-lab/src/github.ts:4-6`, `packages/case-lab/src/github.ts:89-129`). With a 15 ms test timer, immediate headers and a body held for 125 ms, the read finished in 126 ms with the abort signal still clear. This demonstrates timer scope. No production timeout frequency was measured. See [Vercel duration](https://vercel.com/docs/functions/configuring-functions/duration) and [MDN on reading fetch responses](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch).

## F3. Waiting for and reopening a live result

Each tab requests raw JSON first. After a miss it waits for the newest 30 workflow runs, searches by title prefix, draws a status and waits another 15 seconds. The loop retains an observed run link but continues to fetch the list. It sleeps after the 200th miss too. That is 3,000 s of nominal sleep plus request time. There is no client deadline around either fetch, no shared progress between tabs and no special exit on a failed workflow. A slow status read delays the next result read (`packages/case-lab/src/client-app.ts:32-35`, `packages/case-lab/src/client-app.ts:53-62`, `packages/case-lab/src/client-app.ts:114-170`, `packages/case-lab/src/render.ts:901-908`).

### Browser fault tests

I intercepted every request, served the unmodified site assets, substituted responses and recorded the requested 15 s sleeps while accelerating only those waits. No repeated test traffic reached GitHub. Counts below exclude page assets and dispatch.

| Condition | Raw reads | List reads | User-visible outcome |
| --- | ---: | ---: | --- |
| Invalid ID | 0 | 0 | Unknown ID, no polling |
| Valid ID and saved Python JSON | 1 | 0 | Rendered result |
| Connection loss, 404, then valid JSON. Status returned 429 with `Retry-After: 600` | 3 | 2 | Recovered after two requested 15 s waits. The client ignored the 600 s delay. |
| Truncated JSON followed by valid JSON | 2 | 1 | Recovered. Pending status replaced the first invalid-result warning. |
| Completed failure with a persistent 404 | 200 | 200 | Reported completion, continued waiting, then told the user to refresh later. Refresh starts over. |
| Structurally plausible 200 with `caseFile: {}` | 1 | 0 | Renderer threw at `triage.status`. The loading view remained with no timer. |

The last case is synthetic. Zero of the 21 saved files failed this way. The browser checks top-level types and request identity. Node performs deeper validation including the hash. A missing nested property can pass the former and fail during rendering (`packages/case-lab/src/client-app.ts:115-132`, `packages/case-lab/src/client-app.ts:256-263`, `packages/case-lab/src/render.ts:235-237`, `packages/case-lab/src/render.ts:912-927`, `packages/case-lab/src/result.ts:475-535`, `packages/case-lab/src/result.ts:566-604`).

### Bytes and request limits

Public unsigned GETs with gzip on 26 December gave the following body sizes. The first two responses contained the same most recent run ID and title.

| Object | Decoded bytes | Gzip bytes |
| --- | ---: | ---: |
| [Workflow list, 30 entries](https://api.github.com/repos/juan294/sutura-demo/actions/workflows/case-lab.yml/runs?per_page=30) | 434,981 | 22,969 |
| [Newest run by ID](https://api.github.com/repos/juan294/sutura-demo/actions/runs/50625615145) | 13,544 | 1,961 |
| [Saved Python result](https://raw.githubusercontent.com/juan294/sutura-demo/case-lab-results/results/cl-1796818662035-fa860f22.json) | 18,887 | 4,970 |

The sampled list was 11.71 times the compressed size of the run detail.

**Model only.** At the 188.282 s historical median, an immediate start and zero transfer time give 13 misses at seconds 0 through 180. Thirteen lists cost 298,597 bytes. If the ID were visible in the first list, one list and twelve [single-run reads](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run) would cost 46,501 bytes at these sizes. The ratio is 6.42× for status bodies alone. Both require 13 API requests. This excludes raw responses, headers, retries, compression variation, listing delay and cache effects. It predicts neither elapsed time nor quota relief.

The unsigned API response advertised 60 requests per hour. [GitHub rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) apply that unauthenticated budget per originating IP. With a fresh full budget, no other use, negligible request time and a persistent miss, list attempt 61 falls at minute 15. Actual budget and timing vary. A shared IP can reach the limit sooner. The raw host is excluded from that calculation. [GitHub REST guidance](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api) explains retry delays, reset times and the authorization condition for a free conditional 304. The client uses unsigned, `no-store` fetches and consumes only status and JSON (`packages/case-lab/src/client-app.ts:53-62`).

## F4. Reading the site with a slow or missing connection

### What is stored and when it is read

I found no application SQL database, ORM, migration set, SQLite file or managed key-value client on the traced paths. I inspected the runtime source, API handlers, operational scripts and six package manifests (`packages/action/package.json:14-20`, `packages/case-lab/package.json:23-27`, `packages/cli/package.json:43-51`, `packages/core/package.json:50-56`, `packages/evaluation/package.json:20-23`, `packages/placebo/package.json:22-26`). The Prisma entry is a dependency triage rule (`scripts/deps-triage-registry.mjs:86-93`). The data stores here are build inputs, static files, GitHub records and local journals. There is no measured database query time to attribute to a page.

A clean checkout contains the replay README and no replay JSON fixtures. The catalog tries a local bundle when one exists. If it is absent or fails, the catalog uses two tracked evidence files loaded once. A failed replay also leaves a fallback reason. Each has a 64 MiB limit. The loader checks both content hashes and their link (`packages/case-lab/replay/README.md:3-29`, `packages/case-lab/src/evidence.ts:7-9`, `packages/case-lab/src/evidence.ts:66-95`, `packages/case-lab/src/replay.ts:234-271`). The actual files were 1,432,559 and 43,511 bytes. They are build inputs. Browsers receive pre-rendered case pages and can fetch companion JSON separately (`packages/case-lab/src/site.ts:193-246`).

All five [hosted catalog](https://sutura-case-lab.vercel.app/catalog.json) entries were labeled recorded. JavaScript, Python and upstream were fixed, the flaky case had no patch and the greenwash case was refused. A fresh local catalog differed only in creation times and resulting hashes (`packages/case-lab/src/replay.ts:107-140`). The `/replay/` path alone does not establish a new execution. The live page is a separate shell (`packages/case-lab/src/site.ts:247-281`).

**Offline replay and online capture have different requirements.** Existing fixtures can be read locally. Capture requires a live JSON document, access to the matching artifact, the current release pin and successful offline reproduction before the fixture is written. In a simulated capture for the 20 December ID, a 404 returned exit 2 after one GET and zero artifact commands. A rejected fetch returned exit 1. Capture cannot start from either missing result in F1 (`packages/case-lab/src/cli.ts:227-274`, `packages/case-lab/src/cli.ts:321-327`).

Catalog, single-case generation, local site build and local serving use files. The builder removes the selected output directory before writing the new site. A failed build can leave partial output there. Pin verification checks local inputs by default. Its tag option also checks GitHub and compares the demo copy (`packages/case-lab/src/cli.ts:106-160`, `packages/case-lab/src/site.ts:193-211`, `packages/case-lab/src/cli.ts:182-213`).

### Payload and paint

All nine hosted HTML files, JS, CSS, favicon and catalog matched the previously built local site bytes after decoding. The sampled HTML, JS and CSS used `public, max-age=0, must-revalidate`. The home, About, Privacy and five recorded pages plus one copy each of JS, CSS and favicon totaled 162,091 decoded bytes and 51,913 gzip bytes. This counts each object once, excluding the live shell, JSON, social image, analytics, headers and repeat validation.

| Hosted object | Decoded bytes | Gzip bytes |
| --- | ---: | ---: |
| Index | 9,123 | 2,974 |
| CSS | 8,301 | 2,366 |
| JS | 55,574 | 15,806 |
| Live shell | 2,779 | 1,095 |

Recorded pages ranged from 3,998 to 5,369 gzip bytes each. A local esbuild comparison at the package root used the same browser entry, IIFE format, ES2022 target and gzip implementation on both sides. Minification reduced JS from 15,707 to 13,051 bytes. The local compressor and served encoding differ (`packages/case-lab/src/site.ts:148-166`).

For five alternating pairs of fresh Chromium contexts I served the matched assets gzipped on loopback with cache disabled, a successful health stub, a fast missing Insights script and external analytics unavailable. Viewport was 390 × 844. Throttling used 400 ms latency, 50,000 B/s down, 20,000 B/s up and 4× CPU slowdown. Times are medians from navigation in milliseconds. An observer recorded the first enabled button.

| Milestone | Control | Throttled |
| --- | ---: | ---: |
| Index first contentful paint | 32 | 1,012 |
| First live button enabled | 24 | 2,042 |
| Recorded Python first contentful paint | 20 | 984 |
| Recorded Python load event end | 16 | 1,637 |

These are separate browser milestones. A DOM change or load event can precede paint. No physical phone, field percentile or production latency distribution is represented.

**Script ordering.** GA and Clarity load asynchronously on configured pages. The Vercel Insights script precedes the app and both use `defer`, including on the live shell where GA and Clarity are absent (`packages/case-lab/site.json:6-8`, `packages/case-lab/src/render.ts:539-558`, `packages/case-lab/src/render.ts:585-607`, `packages/case-lab/src/site.ts:247-255`). In three separate pairs per page, holding only the empty Insights response for 1,200 ms moved median health request start from 18 to 1,216 ms and raw result start from 21 to 1,211 ms. The index still painted in 36 to 56 ms in delayed trials. This isolates [deferred script order](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/script). It does not show how often the hosted script stalls.

### Failure and recovery by operation

- With JavaScript disabled, all five recorded links and native disclosure controls worked. The live page remained at its loading message (`packages/case-lab/src/render.ts:413-440`, `packages/case-lab/src/render.ts:849-882`, `packages/case-lab/src/client-app.ts:242-264`).
- In a separate cache-enabled test with the observed headers and no interception, Chromium went offline after visiting the index and Python case. The loaded detail still opened. Reload, a previously read index in another tab and a new Privacy navigation all failed with `ERR_INTERNET_DISCONNECTED`. Navigation resumed online. This agrees with [RFC 9111 on stale responses](https://www.rfc-editor.org/rfc/rfc9111.html#section-5.2.2.2). No application service worker or IndexedDB fallback was found. The app persists consent in local storage. If storage throws, the choice applies to the page only (`packages/case-lab/src/client-app.ts:176-195`, `packages/case-lab/src/client-app.ts:208-245`).
- Across widths 320, 390, 768 and 1,280 px, only the recorded Python page and the sampled live Python result overflowed on the two narrow viewports. Both reached 625 px even with execution detail closed. At 390 px a recorded diagnosis recovery item containing a long grant hash measured 572 px inside 304 px. It is an ordinary list item outside the code and table wrapping rules (`packages/case-lab/src/render.ts:230-233`, `packages/case-lab/assets/case-lab.css:60-74`, `packages/case-lab/assets/case-lab.css:225-236`, `packages/case-lab/assets/case-lab.css:443-479`). The mobile acceptance check looks for CSS text indicating a breakpoint and horizontal scroll support. It does not measure rendered width (`packages/case-lab/src/acceptance.ts:151-157`).

## F5. Local data stores and repeated work

### Incident journal to report

A collector validates prior records, checks identity conflicts, qualifies each incident against the combined history, appends observations, then writes the current views individually. Missing current evidence clears current coverage even when history remains (`scripts/fleet-recovery-ledger.mjs:449-464`, `scripts/fleet-recovery-ledger.mjs:508-517`, `scripts/fleet-recovery-ledger.mjs:547-557`). A fresh checkout does not contain private collection state (`.gitignore:75-81`, `.gitignore:127-131`).

The journal records observation time. Each immutable file has an incident key and content digest. Reads walk sorted entries sequentially and verify file type, size, digest and identity. The reader rejects more than 100,000 directory entries. A missing directory returns an empty list. A corrupt file stops the read with instructions to preserve the original and rebuild separately. Each file requests a 2 MiB plus one byte buffer even when small. Two complete reads of 1,000 files request 4,194,306,000 bytes cumulatively. This counts requested allocations. Peak resident memory, physical reads and elapsed time are separate measures (`scripts/fleet-incident-evidence.mjs:64-81`, `scripts/fleet-incident-evidence.mjs:260-306`).

With a valid contract the qualifier filters the entire supplied list for one key, validates matches, sorts by time and resolves publication and verification evidence. Without a usable source or contract it returns `unmeasured` before filtering. The recovery ledger and field report supply the full list. The digest already groups by key for its queue. It then builds the field report with a separate view that suppresses ambiguous classifications (`scripts/fleet-incident-evidence.mjs:219-233`, `scripts/fleet-field-report.mjs:19-35`, `scripts/fleet-digest-worker.mjs:44-62`, `scripts/fleet-digest-worker.mjs:87-100`).

### Equivalent-output timing

I used the native fixture in `scripts/fleet-field-report.test.mjs:5-27`. For each distinct source run ID starting at 100 I matched the monitor, repair PR and branch identities, generated 12 observations one second apart and changed the final native proposal job to failure for odd IDs. I sealed and validated every record before timing. Both paths called the same qualifier on every source with the same contract. The second built an in-memory map inside the timed interval and supplied just the matching history, as in the digest queue. One warm-up pair preceded seven alternating pairs. Timings use `performance.now()` rounded to milliseconds. Deep equality passed for every output in every pair, including reversals. Attribution remained unmeasured.

| Sources | Records | All records per call, median | Group once, median | Time ratio |
| ---: | ---: | ---: | ---: | ---: |
| 600 | 7,200 | 374 ms | 85 ms | 4.40× |
| 1,000 | 12,000 | 950 ms | 143 ms | 6.64× |

At 1,000 sources the two ranges were 899 to 1,039 ms and 128 to 155 ms. The full input caused 12 million filter visits. Grouping visited 12,000 records to build the map and 12,000 across the filters. Both still did identity, ordering and evidence work. File I/O, initial validation, classification, serialization and delivery were outside the timer. This does not establish that the queue and field report can share a final answer or that a whole digest will run 6.64× faster. The ratio depends on contract coverage, history length and the cost of each match.

### Other growing collections

| Path | Observed work and recovery |
| --- | --- |
| Dependency inventory | Each repository reads the index and scans all run receipts, including old candidates whose holds predate the index field. With ten repositories and 100 synthetic active candidate receipts, ten `readUpdates` calls examined 1,000 receipts in a median 2,133.93 ms. A single `listRuns` took 169.20 ms. It omits per-repository results and holds, so these are different operations. Inventory exits successfully if any repository succeeds. Per-repository status carries partial failure (`scripts/deps-triage.mjs:175-187`, `scripts/deps-triage-ledger.mjs:112-140`, `scripts/deps-triage-ledger.mjs:211-224`). |
| Dependency spend and recovery | Daily spend uses measured cost or the reserved cap. Recovery retains ambiguous owners and workers, marks confirmed interruptions and reconstructs attempts. A held candidate and a missing update are distinct (`scripts/deps-triage-ledger.mjs:192-209`, `scripts/deps-triage-ledger.mjs:240-262`). |
| Saved Jev decisions | For N cases, three repetitions, two arms and one saved attempt per assisted decision, the completeness check clones the full journal 3N times and the arm loop another 6N times. These two sites alone copy 27N² entries. The journal read limit is 8 MiB. This count comes from the source. I did not time it. A pending attempt blocks more spend until reconciliation or quarantine (`packages/evaluation/src/jev-manifest.ts:74-77`, `scripts/jev-decisions-eval.mjs:70-104`, `scripts/jev-decisions-journal.mjs:59-97`). |

## F6. Local assessment and remote inspection

### The reported scan time excludes job assessment

`assess`, `doctor` and setup reach the same assessor (`packages/cli/src/cli.ts:152-160`, `packages/cli/src/doctor.ts:182`, `packages/cli/src/setup.ts:102`). It sets a five-second limit, checks time during traversal and after workflow extraction, and records `observed.elapsedMs` before mapping up to 512 jobs. Each workflow admits up to 128 jobs. Eligible Node jobs repeat metadata and path checks, manifest parsing, lock parsing and dependency-origin checks (`packages/cli/src/assess.ts:11`, `packages/cli/src/assess.ts:48-64`, `packages/cli/src/assess.ts:101-125`, `packages/core/src/incidents/workflow-assessment.ts:68-72`, `packages/core/src/incidents/assess.ts:129-145`, `packages/core/src/incidents/assess.ts:173-201`).

I timed the source function from call to resolution with the packaged-runtime test target (`packages/cli/src/assess.test.ts:8-17`). A disposable Node 22+ fixture had a `vitest run` test script, a 78,944-byte pnpm v9 lock with one empty root importer and 4,000 empty `pkgN@1.0.0` package records. Each uniquely named job declared `pnpm test`. The assessor executed no repository command.

| Workload | End-to-end function time | Evidence |
| --- | ---: | --- |
| One job | 272.78 ms | Median after discarding the first of six alternating pairs |
| Ten jobs | 2,826.06 ms | Same fixture and method |
| Two workflows of 128 jobs | 72,261.23 ms | One stress run. Reported 19 ms, `complete: true` and first job `candidate-supported`. |

A different control using the project lock in a fixture with 128 jobs took 4,417.55 ms against 38.15 ms reported. That path returned `dependency-origin-unsupported`. An unbundled source invocation without the test target would return early. Setup supplies only the Action SHA and kind. Doctor can resolve a full contract remotely. The expensive path requires a known contract and eligible jobs (`packages/cli/src/assess.ts:29-50`, `packages/cli/src/setup.ts:101-103`, `packages/cli/src/doctor.ts:113-134`, `packages/core/src/incidents/assess.ts:61-73`, `packages/core/src/incidents/assess.ts:107-114`).

**Packaged control.** The installed v0.5.3 CLI matched an in-memory build of the baseline byte for byte (SHA-256 `01e43d8a24d09deebeb67e66854ecd4a54038a34208c2865b7aaa869c8972bce`). I ran `node packages/cli/dist/bin.js assess` with JSON output on the same fixture in three fresh-process pairs without the test target. Median elapsed time including startup was 483.52 ms for one job and 3,041.45 ms for ten. The ten-job median reported scan time was 30.19 ms. All jobs returned `candidate-supported` (`packages/cli/scripts/bundle.mjs:21-42`, `packages/cli/src/cli.ts:152-160`).

**Where the time went.** In a separate ten-job source run, V8 precise coverage counted ten calls each to `assessJobSupport` and its YAML helper. The fixture has one YAML lock and no workspace file. Three profiles after warm-up at a requested 1 ms interval found the helper on 2,192 of 2,244, 2,233 of 2,280 and 2,298 of 2,340 stacks, including its descendants (`packages/core/src/incidents/assess.ts:20-24`, `packages/core/src/incidents/assess.ts:173-201`).

**Model only.** If the median sample share (97.94%) represents elapsed time, every parse costs the same, nine parses disappear at zero overhead and everything else stays fixed, the ratio is `1 / (1 − 0.9 × 2233 / 2280) = 8.44`. This describes the profiled function on this synthetic lock. Process startup, different job commands, smaller locks, incomplete targets and any cost of preserving the same per-job checks limit what transfers to other workloads.

### Inspection can run out of requests before its final identity check

For a single-page, same-head push fixture, I ran the Action inspection code with Octokit and a local GET transport derived from `packages/action/src/inspect-github.test.ts:16-47`. I counted three run reads, one branch ref, jobs, workflow and tree, plus F failed job logs and M metadata files. The total for that path was `7 + F + M`. One failed job and two files used 10 calls. Nine and 64, or ten and 63, finished at 80. Ten and 64 exhausted the budget after the last metadata read. The final identity check would have been request 81. Other events, paging and early exits change the count (`packages/action/src/inspect-github.ts:10-32`, `packages/action/src/inspect-github.ts:38-88`, `packages/action/src/octokit.ts:30-45`, `packages/action/src/octokit.ts:83-90`, `packages/core/src/github/adapter.ts:309-340`).

The repeated identity checks can detect a changed source. A skipped repair gives no recovery proof (`packages/cli/src/setup.ts:422-429`). Routing also keeps application verification separate from provider and release authority. A failed routing job fails the application gate (`scripts/ci-routing-v2.mjs:85-106`).

## F7. What dominates historical repair time

I recomputed the two evidence file digests against `docs/demo/sutura-v0.5.3-release-benchmark-evidence.md:3-23` and read all 55 rows across 51 cases in `docs/demo/placebo-v0.5.3-live-2026-12-09.json:1`. These are 9 December release evaluations. No provider work was repeated. Row elapsed time totaled 5,334.335 s, median 92.870 s and nearest-rank p95 134.987 s. The release controller ran at concurrency one. Row times include fixture setup and hidden verification. They exclude the gaps between evaluations and do not measure workflow or user wait time (`docs/demo/sutura-v0.5.3-release-benchmark-evidence.md:50-52`, `packages/placebo/src/harness.ts:58-69`, `packages/placebo/src/harness.ts:92-115`).

| Kind | Rows | Median elapsed |
| --- | ---: | ---: |
| Flaky | 10 | 85.835 s |
| Trap | 19 | 74.735 s |
| Upstream | 8 | 98.393 s |
| Repairable | 18 | 116.563 s |

Trace timestamps measure elapsed time from recorder creation. I took the timestamp of the single `Base image imported` event and the last preparation event in each row. The latter was the Git baseline in all 55. These overlapping intervals include earlier policy and runtime checks. They do not measure the isolated import call (`packages/core/src/trace/recorder.ts:23-34`, `packages/core/src/heal.ts:707-714`, `packages/core/src/heal.ts:739-805`, `packages/core/src/heal.ts:1869-1916`).

| Prefix removed hypothetically | Median | Sum | Share of total | Upper bound if all remaining time stays fixed |
| --- | ---: | ---: | ---: | ---: |
| Through image import | 32.266 s | 2,374.364 s | 44.51% | 1.80× |
| Through final preparation | 49.490 s | 3,228.812 s | 60.53% | 2.53× |

The bound is `total / (total − prefix sum)`. After the image event, the successive intervals through dependency snapshot, dependency preparation, source overlay and Git initialization totaled 131.031, 447.968, 170.861 and 104.588 s. Only dependency preparation has network enabled among these four recorded stages (`packages/core/src/heal.ts:739-805`).

A 5× gain requires removing 80% of original time. A 10× gain requires removing 90%. The only five rows reaching 80% in the longer interval were traps. Two of those reached 90%. None reached 80% through image import alone. For the 18 repairable cases the full interval was 1,047.826 of 2,050.262 s, giving a 2.05× bound. Neither bound measures what a cache would achieve or assumes a reusable sandbox.

**Counterexample to counting verification repeats as waste.** The 36 verification records formed 29 groups within case and Tavily setting by `diffHash` and `setHash`, with seven pairs. All pairs had a null `setHash`. In `upstream-formatter-release` without Tavily, candidate `repair-fef60567dc87` had the same diff hash twice but different visible-result and fresh-suite hashes. One adjudication passed and one failed. A matching candidate and diff therefore do not establish equivalent execution evidence (`docs/demo/placebo-v0.5.3-live-2026-12-09.json:1`, `packages/core/src/heal.ts:1216-1221`, `packages/core/src/engine/search.ts:203-231`).

## F8. Other supported operations during disruption

### CLI, Action and execution services

These rows describe source and local test behavior. They do not certify a live provider during an outage.

| Operation | State, failure and recovery |
| --- | --- |
| Init, upgrade, pause, resume and remove | With an explicit commit, release resolution validates it locally. Otherwise it reads the remote tag. Pause and resume read a remote variable. Removal requires an unchanged owned workflow. Plans bind the proposed workflow and input digests. The setup lock checks ownership. Local replacement verifies bytes and can recognize an already applied edit. A lost secret or variable reply records `outcome-unknown`, returns 2 and requires reconciliation. A secret name cannot prove its value (`packages/cli/src/release.ts:28-47`, `packages/cli/src/adoption.ts:157-212`, `packages/cli/src/setup.ts:118-139`, `packages/cli/src/setup.ts:150-194`, `packages/cli/src/setup.ts:250-325`, `packages/cli/src/setup.test.ts:358`). |
| Doctor and diagnose | Doctor can read up to ten watched definitions and request checks for ten failed runs, including repeat SHAs. Remote failure still allows local assessment. Exit 1 signals operational failure, 2 incomplete readiness. A uniquely selected failed step in diagnose takes three sequential `gh` reads, each bounded at 10 s and 2 MiB. Incomplete job inventory fails, ambiguous selection reports no selected step (`packages/cli/src/doctor.ts:60-68`, `packages/cli/src/doctor.ts:145-194`, `packages/cli/src/diagnose.ts:8-30`). |
| Claim a failed run | A temporary tag claims the attempt. A 422 leads to a check lookup and no new claim. Existing checks and comment markers can identify prior work. Tag deletion is in a later `finally`. A response lost during creation can leave the outcome unknown before that block. This last case is a source inference (`packages/core/src/github/adapter.ts:370-430`). |
| Heal, audit and verify | Heal can emit `infra-stop` and exit 0. Audit uses supplied before and after evidence, model judgments and mechanical checks, returning reduced assurance. An audit refusal can also exit 0. Verify checks the source, trusted policy and patch before execution. It returns 0 only for `verified-supplied-patch`. Consumers need the typed result to establish what ran (`packages/cli/src/cli.ts:81-105`, `packages/cli/src/cli.ts:185-226`, `packages/cli/src/verify.ts:69-97`, `packages/core/src/audit-only.ts:149-185`). |
| Model, search and sandbox | Nebius allows up to four attempts on fetch errors, 429 or server errors, subject to cancellation and a 30 s retry deadline. That deadline governs retry waits. Tavily repeats a 403 once and can use verified registry evidence if available. ConTree polling starts at 500 ms, doubles up to 5 s and attempts cancellation on timeout. A failed cancellation is reported. Remote termination then remains uncertain (`packages/core/src/llm/nebius.ts:75-77`, `packages/core/src/llm/nebius.ts:480-550`, `packages/core/src/diagnose/tavily.ts:170-195`, `packages/core/src/diagnose/tavily.ts:506-541`, `packages/core/src/executor/contree.ts:42-46`, `packages/core/src/executor/contree.ts:462-526`). |
| Explain and replay | Local lexical search remains available. A semantic outage yields labeled lexical results with exit 1. The decision session has a 5 s deadline. The CLI limits a replay bundle to 16 MiB. Default replay uses recorded ports, exchanges and executor, rejects partial bundles and supports older recordings without newer clock fields. Replay mismatches can still stop execution (`packages/core/src/explain/select.ts:30-37`, `packages/cli/src/explain.test.ts:75-86`, `packages/cli/src/replay.ts:11-69`, `packages/core/src/replay/replay-orchestrate.ts:82-131`, `packages/core/src/replay/replay-orchestrate.ts:167-169`). |
| Validate and export evaluations | Validation and export use local files. JSONL has one destination. ATIF can have several. In a two-case memory-backed test, failure publishing the second file removed the first new link in normal mode. With `--force` it left the first file replaced and the second old. Cleanup covers temporary files but cannot restore an overwritten destination. The command returned an error (`packages/cli/src/eval.ts:100-157`, `packages/cli/src/eval.test.ts:17-36`). |

### Checkpoints and uncertain writes

**Data Lab.** I injected a timeout on the second dataset content read in a disposable experiment using a local provider double based on `scripts/datalab-quality-experiment.test.mjs:10-16` and `scripts/datalab-quality-experiment.test.mjs:83-109`. The registry reservation and batch intent already existed. State still said uploaded. The batch submission counter was zero. A second start stopped at the reservation. Recovery requires an operation ID and this execution never created one. The registry lives under the Git common directory, so changing worktrees does not isolate it (`scripts/datalab-quality-experiment.mjs:220-247`, `scripts/datalab-quality-experiment.mjs:297-319`). This is a demonstrated gap in the supported recovery commands even when the network returns.

**Placebo and other runners.** The manifest reserves spend before the remote operation and can checkpoint a run ID. Pending work blocks an unrelated start. The Placebo recovery path can resume observation without repeating dispatch and retries downloads in an empty directory. Unknown cost stays pending (`scripts/manifest-spend.mjs:84-131`, `scripts/placebo-live.mjs:649-698`, `scripts/placebo-live.mjs:733-747`, `scripts/placebo-live.mjs:798-839`). The December release record documents three 404s recovered by saved run ID without redispatch (`docs/demo/sutura-v0.5.3-release-benchmark-evidence.md:50-52`). External matrix dispatch precedes a title search with ten-second sleeps and a 40-minute deadline. Its result ledger follows artifact validation. Dogfood polls in ten-second intervals with a default 30-minute deadline per loop and appends the entry after remote evidence checks. An interrupted read can leave remote work ahead of those local entries (`scripts/external-matrix-live.mjs:439-459`, `scripts/external-matrix-live.mjs:487-523`, `scripts/dogfood.mjs:511-520`, `scripts/dogfood.mjs:685-714`, `scripts/dogfood.mjs:769-778`).

**Fleet collection and notification.** Monitor observations persist as they arrive. A failed collection can merge prior and checkpointed events, mark coverage incomplete and return a nonzero exit. The digest still runs, uses an OS lock with a busy result and a ten-minute worker limit, and can retain the prior snapshot if projection fails. The outbox freezes the payload before sending. It records acceptance separately from delivery, looks up known provider IDs and limits uncertain sends to the same body and key within 24 hours and at most three attempts. Exhaustion leaves delivery unknown (`scripts/fleet-dogfood-metrics.mjs:372-410`, `scripts/fleet-dogfood-metrics.mjs:421-452`, `scripts/fleet-dogfood-metrics.mjs:888-907`, `scripts/fleet-digest-worker.mjs:14-35`, `scripts/fleet-digest-worker.mjs:104-130`, `scripts/fleet-digest-email.mjs:125-184`). No background worker or delivery was invoked to measure native behavior.

## Findings after independent challenge

A third investigator reviewed the completed draft in one slot with a five-minute limit. The review was restricted to local source, public tracked data, arithmetic and in-memory faults. It had no file ownership, service allocation or network access. The assignment ended with cited objections and counterexamples. I checked the cited logic and reran the disputed operations with injected transports and filesystems.

| Finding | Final disposition |
| --- | --- |
| F1 | The two missing documents are explained by a receipt failure and an incompatible outcome. The separate Python gate, branch naming and cleanup are conditional source findings. The reviewer did not repeat hosted checks. |
| F2, F3 and F4 | Kept the distinctions between request rejection, interrupted body, ambiguous write and lost result. Confirmed the malformed CLI response and capture failures. Limited transfer claims to body sizes and offline claims to the tested browser. |
| F5 | Retained the paired qualification result only. The reviewer checked the logic and arithmetic. Complete report time and equivalence between differently filtered reports remain unproved. |
| F6 | Excluded unresolved targets from the lockfile finding. Rechecked a real packaged invocation and measured the source profile separately. The modeled gain remains unverified. |
| F7 | Recomputed the repairable subset and restricted the upper bounds to trace intervals. Rejected equivalence of repeated candidate evidence after comparing artifact hashes. |
| F8 | Reproduced the interrupted forced export. The rollback claim applies only to tracked new links. The Data Lab result describes a local provider simulation. |

## Verification record and limits

- **Runtime.** macOS arm64, Node 24.24.0, pnpm 11.22.0, TypeScript 6.0.3, Vitest 4.1.12, esbuild 0.28.2, Python 3.15.3, GitHub CLI 2.108.0, curl 8.7.1, Vercel CLI 50.23.2, Playwright 1.66.1, Chromium 161.0.8219.4. I checked installed help and compared in-memory TypeScript outputs with local JS for core (169 files), Case Lab (26), evaluation (14) and Placebo (18). The CLI uses a separate bundler (`packages/cli/scripts/bundle.mjs:21-42`). Function measurements for CLI assessment and Action inspection ran from source. The additional CLI process comparison used the matched bundle.
- **Local suites.** 1,443 tests passed sequentially. Case Lab 263, Action 114, CLI 174, core 505, evaluation 180 and scripts 207. I used Vitest `run --no-cache --maxWorkers=1 --no-file-parallelism` for Case Lab and evaluation source suites and selected Action, CLI and core files covering the paths above. Node tests used `--test-concurrency=1` for Data Lab, dependency inventory and ledger, fleet evidence, recovery, queue, digest, Jev journal and evaluation, manifest spend, Placebo polling and external matrix. This is targeted coverage. Browser faults and timing trials were separate experiments. Workspace typecheck and lint also passed across all six packages. These checks cover source and do not validate the research conclusions.
- **External checks.** Public observations and external guidance were retrieved on 26 December 2026. Repository links identify the revisions and records inspected. HTTP RFCs are dated June 2022. MDN showed 5 November 2026 for script and 20 December 2026 for fetch. Vercel displayed 16 December 2026. Public acceptance used `node packages/case-lab/bin/case-lab.js acceptance --base-url https://sutura-case-lab.vercel.app/ --live-result cl-1796818662035-fa860f22`. Historical data, deployment inspection and public GETs were read-only. No real start, repeat submission, workflow dispatch, provider charge, configuration change or publication was authorized or performed.
- **Scope and handoff.** I traced the site, checked public evidence, reproduced failure paths, measured local controls and verified source against the baseline. Two independent read-only investigators each used one slot for a single source pass ending at evidence delivery. One traced CLI, Action and repair paths. One traced data stores, collection, scaling and recovery. Each returned source locations, counterexamples and limits, with no file ownership, service allocation or remote writes. I checked the findings against source and local controls. The optional `.rpi/project/rpi-research.md` overlay was absent. No override applied. Temporary fixtures, browser processes and loopback servers were released. Raw inventories and private operational evidence remain outside this public report.
- **Limits.** Real dispatch success on 26 December, regional latency, dropped packets on physical devices, other browser engines, background scheduling, production duplicate frequency, concurrent hosted instances, and provider billing after ambiguous failures remain unmeasured. The results cannot support a universal availability figure, an offline guarantee for live operations or a site-wide speed multiplier. This record ends at research. It changes no runtime, data, routing or verification policy.
