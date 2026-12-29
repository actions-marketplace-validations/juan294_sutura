# Phase 8. Recover interrupted batch preflight and local exports

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · F8 · Requires phase 7 acceptance. Keep these changes isolated from the website and from each other.

## Data Lab

A failed read before submission leaves a retryable uploaded experiment. A potentially submitted operation stays reserved. Start with the second dataset read timing out at `scripts/datalab-quality-experiment.mjs:220-247`. Today an exclusive registry entry and local intent exist even though zero batches were sent. Require neither new file on this failure. As a control, drop the response after accepting the batch and require both files, one submission total and read-only recovery.

Own the run and recovery branches there and their diagnostics at `scripts/datalab-quality-experiment.mjs:297-319`. Keep the existing file formats and exclusive create at `scripts/datalab-quality-experiment.mjs:172-185`. The registry is shared across worktrees. Use a disposable injected registry or isolated temporary Git repository for tests. Never exercise the user's actual registry.

```text
@ runBatch(directory, requestHash, authorization) -> dispatched | retryable read | reconciliation
do:
  1. check prepared content, state hash, uploaded stage, exact request and spend approval
  2. if any prior registry record or local intent exists, stop before network and describe recovery
  3. read the exact dataset version within the existing limit and compare every reviewed row
  4. create the manifest reservation exclusively, then the matching local intent, then submit once
  5. verify source, version, model, time and output identity, save dispatched state, remove local intent
br: competing create -> loser stops, never submit twice
fail: before any claim -> retry the read via a new explicitly authorized run-batch after recovery
fail: after either claim -> keep records, use recover-batch with the original directory and operation id
```

For recovery, require the original directory and matching durable identities, explicitly supplied ID, matching operation and valid chronology. Read only through the provider GET path at `packages/evaluation/src/datalab.ts:850-888`. If local state already records dispatch, resume the existing finalize path. If records disagree, are incomplete or lack a recoverable operation ID, identify the manifest and direct the operator to reconcile against provider history. Never delete or auto-retry a legacy reservation. Existing records cannot distinguish the old interrupted preflight from a lost POST. Preserve upload and recovery at `scripts/datalab-quality-experiment.mjs:207-218`.

## Forced ATIF exports

A caught failure replacing the second sibling restores earlier destinations when safe. At `packages/cli/src/eval.ts:88-157` reproduce a mixed old and new pair after a failed second rename. Preserve the deterministic names at `packages/cli/src/eval.ts:60-67`, explicit force option at `packages/cli/src/args.ts:497-530` and documented behavior at `README.md:494-497`. Single-file JSONL and non-forced no-clobber semantics stay unchanged.

```text
@ exportSiblings(outputs, force) -> complete | restored | recovery required
pre: use the existing bounded manifest reader and validate every output path before publication
do:
  1. create same-directory temporary files exclusively, track only paths this invocation created
  2. for forced multiple outputs, preserve each existing regular file under a unique sibling backup name
  3. verify identities, replace in order, use no-clobber creation for previously absent destinations
  4. record each published file and its identity, remove owned temporary files and backups after success
fail: staging or backup failure -> leave destinations untouched and report any surviving owned file
fail: publication failure -> reverse only verified owned publications, restore backups or remove new links
fail: uncertain ownership or restore failure -> preserve backup, name affected files and report incomplete recovery
```

Extend the file boundary at `packages/cli/src/eval.ts:20-32` with no-follow identity checks. Prefer same-directory hard links for backups. Fail before replacing if preservation is impossible. Keep the original error and distinguish committed outputs with failed cleanup. The CLI exposes the public message at `packages/cli/src/cli.ts:175-183`, so put the recovery action there. This is best-effort rollback for caught errors. A process kill or uncoordinated concurrent writer can still leave mixed files. Preserve the originals, inspect named backups and regenerate from the same manifest to a fresh output stem before any deliberate replacement. No cross-file transaction service.

## Automated acceptance and stop

- Run `node --test --test-concurrency=1 scripts/datalab-quality-experiment.test.mjs scripts/datalab-experiment.test.mjs` after the evaluation build. Extend `scripts/datalab-quality-experiment.test.mjs:83-131`. Inject a read timeout, changed rows, bad authorization, race between two starts, copied directory, orphan intent, corrupted reservation, interrupted state write and lost response. Prove successful explicit restart after preflight, one POST total, zero additional POSTs on recovery, failure on mismatched ID and valid finalization. Moving the read below reservation must break the test.
- Run `pnpm --filter sutura test` and extend `packages/cli/src/eval.test.ts:46-116`. Use a disposable filesystem and controlled errors. Check two and many siblings, mixed pre-existing and new destinations, temporary name collision, changed destination identity, failed backup, failed second rename, restoration failure and cleanup failure. Compare old and restored bytes, rerun deterministically, validate every produced trajectory with the existing validator and verify CLI errors and exit 1. Disable rollback and require the second-rename control to fail. `pnpm run test:atif` alone checks a committed sample (`package.json:35`).
- Run the common gates. Stop for acceptance with file inventories, operation counts and visible recovery instructions. No provider or human check is necessary. A real ambiguous provider outcome remains an operator reconciliation, outside this local test.
