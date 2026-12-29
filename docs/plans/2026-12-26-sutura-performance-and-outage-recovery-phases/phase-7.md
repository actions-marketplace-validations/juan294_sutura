# Phase 7. Read dependency and decision history once per report

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · Remaining F5 · Requires phase 6 acceptance.

Inventory scans its receipt directory once. Resuming a completed Jev evaluation makes one initial journal copy, reuses only the correct assisted decisions and sends nothing. Both optimizations are local to the current invocation. No new disk index or shared abstraction.

## Inventory

The first failing example is ten repositories and 100 active candidate receipts. Count reads through the real ledger and format every repository. Today's ten scans examine 1,000 receipts. A bare listing skips hold computation. Preserve full output for pre-tracking candidates, fresh candidates, mixed outcomes and a partial remote inventory.

Own `scripts/deps-triage-ledger.mjs:211-224` and `scripts/deps-triage.mjs:159-187`. Keep `scripts/deps-triage-run.mjs:147` and `scripts/deps-triage-run.mjs:264-265` on fresh reads and preserve the lock split at `scripts/deps-triage.mjs:102-103`.

```text
@ inventory(repositories) -> formatted output and individual statuses
do:
  1. read one index and one ordered run listing for this report, preserving all validation
  2. group by repository and apply the existing hold rule in the same order on a private copy
  3. use only candidate-ready applied or applied-with-fix receipts, including legacy ones
  4. exclude removed, integrated or superseded receipts exactly as the fresh reader does
  5. keep remote collection, private per-repository and pilot writes, formatting and exit semantics
br: next inventory or any decision to spend, run, finish or recover -> read the authoritative ledger again
fail: invalid local ledger -> report the source error, never print an empty safe-to-proceed conclusion
```

Share the hold rule with the single-repository reader. Identify the inventory as a point-in-time informational report. Keep output order and status fields. Demonstrate that a receipt written mid-inventory is visible to the next decision and the next invocation.

## Saved decisions

Start with complete histories for N cases, three repetitions, two arms and one saved decision each. The two loops at `scripts/jev-decisions-eval.mjs:70-104` can copy 27N² entries. Require a single initial copy and zero provider calls. An off-arm row alone must never let the evaluator skip the exact controller check. Keep `scripts/jev-decisions-journal.mjs:24-41` and `scripts/jev-decisions-journal.mjs:59-116` authoritative.

```text
@ evaluate(manifest, journal) -> observations or pending
do:
  1. keep authorization, reconciliation, journal lock and pending checks ahead of any new work
  2. index the current journal in original order by assist arm, case id and repetition
  3. use that same set for completeness and the first matching saved evidence
  4. retain full attempt identity for lookup, reservation, provider response, settlement and quarantine
  5. after each successful durable change refresh only that affected attempt in the local group
  6. derive provenance from all matching attempts, including new ones, default missing proof to false
  7. preserve alternating arm order, final sidecars, spend and the release of the journal lock
fail: unresolved attempt or failed commit -> stop, reopen the durable record for reconciliation, never resend
```

Own the read loops and updates at `scripts/jev-decisions-eval.mjs:68-131`. Retain the single-attempt transport and one separately reserved retry where permitted. Do not copy the full journal to update the index. Keep manifest, hash, budget, 8 MiB limit and execution provenance rules. The off-arm control corrects a missing arm check. Keep pre-existing valid results identical.

## Automated acceptance and stop

Run `node --test --test-concurrency=1 scripts/deps-triage-cli.test.mjs scripts/deps-triage-ledger.test.mjs scripts/deps-triage-inventory.test.mjs scripts/deps-triage-run.test.mjs` and `pnpm run test:jev-decisions`. Test ten repositories with zero, 100 and 1,000 receipts. Compare all holds, rendered output, private files and partial exit with the original on frozen input. Require one index read and one scan of 100 receipts on the matched workload. Measure seven alternating full-operation pairs after warm-up using identical local responses. Record medians. The previous 2,133.93 ms versus 169.20 ms compared unequal work.

Exercise 1 and 10 Jev cases and the largest valid selected fixture within the manifest and byte limits. Verify copy counts, both arm orders, missing provenance, fresh settlement, retry reservation, restart with pending evidence, reconciliation and outputs. Remove the update-after-commit step and show a reader fails. Restore the per-repository scan and show the count fails. Run the common gates. Stop for acceptance with equality, operation counts and comparison times. No live evaluation, paid decision, schedule or human intervention is required.
