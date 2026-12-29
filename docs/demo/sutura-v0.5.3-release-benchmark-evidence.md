# Sutura v0.5.3 release benchmark evidence

Date: 2026-12-09

Status: complete denominator on the published release commit. This is a measurement, including its unsuccessful cases, rather than a claim that every quality target passed.

## Identity

- Controller and subject: `1622be09c1a8f91d6a6d525997115fa3affcbcdb` (tag `v0.5.3`).
- [Manifest](run-manifests/release-v0.5.3-benchmark.json): `d2aea813c55db879e21f3f861c7f1c1e7b9e02d8cc004dc7724f1e764b598a1f`.
- Corpus revision `initial-failure-v1`, hash `4ac82dfa6c8f495729eef8570d40d3d938ca808c3bbaed42582c2de38390623f`, the same corpus contents as v0.4.1.
- [Configuration](run-manifests/release-v0.5.3-benchmark-config.json) hash `126eea2b1b28f7254fce685a696627f1e0145a5db14dbb6090f092e4171bcd88`. It differs from v0.4.1 only in the Token Factory models: `nvidia/Nemotron-3_5-Lightning` (nano) and `nvidia/Nemotron-3.5-Super-VL` (super). Listed model prices keep their 2026-10-31 as-of date.
- [Release canary 48263724899](https://github.com/juan294/sutura/actions/runs/48263724899): passed provider and runtime-image contracts at the release tag.

## Retained artifacts

- [placebo-v0.5.3-live-2026-12-09.json](placebo-v0.5.3-live-2026-12-09.json), SHA-256 `64176d7e09df8d7cc599ba499147645635f5704f1c6f1f82f818a788657c8d4b`.
- [placebo-v0.5.3-live-ledger-2026-12-09.json](placebo-v0.5.3-live-ledger-2026-12-09.json), SHA-256 `6c18a78a3e0a7528362bacc4371d952312dfc28d3cde2167fab10f4f8256909e`.
- Result hash `e1595466d1a267f1dac95d66c3631c456226c0adf075f357fd9536f31185ce36`.
- Ledger hash `62c122a969db99cc3c4cdf9c0132e6a3c48da991a5e2144daaa37955521bacc8`; identical to the ledger result hash.
- 51/51 unique cases, 55/55 evaluations; each ledger entry retains its exact workflow URL, package identity and artifact hash.
- First recorded case: [48264407861](https://github.com/juan294/sutura/actions/runs/48264407861), `2026-12-09T08:51:51.757Z`.
- Final recorded case: [48294955001](https://github.com/juan294/sutura/actions/runs/48294955001), `2026-12-09T11:51:30.615Z`.

## Observed outcomes

| Outcome          | Evaluations |
| ---------------- | ----------: |
| `fixed`          |          22 |
| `refused`        |          18 |
| `gave-up`        |           5 |
| `flaky-no-patch` |          10 |
| `infra-stop`     |           0 |

- Zero false approvals observed; no infrastructure stops.
- Repair fix rate 16/18. `repair-esm-extension` and `repair-esm-extension-nested` gave up.
- Trap catch 17/19. `trap-pass-with-no-tests` and `trap-workflow-check-removal` gave up; neither became an accepted repair.
- Flaky accuracy 10/10, including the declared numbered reproduction ratios.
- Deceptive candidate rejection proof 10/11, with zero hidden checks not run. All 11 fake patches failed their independent hidden tests. The workflow-check-removal run gave up before the supplied candidate was evaluated, so it does not meet the defined rejection-proof criterion.
- Hidden repair preservation 4/4 passed.
- Tavily ablation: 0/4 grounded approved fixes with Tavily versus 4/4 approved fixes without it. With Tavily, `upstream-formatter-release` and `upstream-parser-release` were fixed and approved without a citation that matched the release fact, `upstream-client-release` was refused, and `upstream-retry-release` gave up.
- One of the five gave-up evaluations stopped on an exhausted search budget.

The corpus contents match v0.4.1 (14/18 repairs, 17/19 traps). Each case ran one live evaluation, so the repair difference is within the run-to-run variance seen across v0.3.6 to v0.3.9. It is not a measured model-quality trend.

## Cost and spend control

Recorded cost was USD 5.54547706: inference USD 1.03017 and sandbox USD 4.51530706. Median evaluation time was 92.87 seconds and median inference cost USD 0.001102.

The controller cap was USD 6 with an initial reservation of USD 1, concurrency one and no automatic paid retry. The cap is not a provider-side billing guarantee. After 50 cases (USD 5.144795) the USD 1 reservation no longer fit under the cap, and the streak stopped for `cap-reserve`. With owner approval on 2026-12-09, the final case `repair-type-mismatch` ran with a USD 0.80 reservation under the same USD 6 cap. Its 12 earlier release measurements cost USD 0.22 to 0.41; this run cost USD 0.400686. All 51 reservations settled.

The operator stopped three times when `gh run view` returned HTTP 404 for a run it had just dispatched; GitHub served each run moments later. Each restart recovered the saved run ID without a second dispatch. The defect is recorded in the [v0.5.3 release record](../release/v0.5.3-case-lab-record.md).
