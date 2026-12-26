# Phase 6. Qualify fleet history without scanning it for each source

[Plan](../2026-12-26-sutura-performance-and-outage-recovery.md) · F5 · Requires phase 5 acceptance.

The recovery ledger and field report process the same evidence with fewer visits. A missing current scan still prevents current coverage. The queue, private report, public projection and digest retain their own meanings.

## First failures and owners

Generate the audited fixture from `scripts/fleet-field-report.test.mjs:5-27`. Use consecutive source IDs from 100 with matching monitor, repair PR and branch identities. For each, seal 12 observations one second apart and fail the final native proposal job for odd IDs. Validate before timing. Use the existing full-list qualifier as the independent oracle. With 1,000 sources the two ungrouped paths each permit 12 million filter visits. Count visits before changing code. Check exact ordered output on 600 and 1,000 sources before increasing scale. Include a corrupt record outside every selected key. It must still prevent publication.

Own `scripts/fleet-recovery-ledger.mjs:449-464` and `scripts/fleet-recovery-ledger.mjs:508-517` for combined histories and incoming membership, `scripts/fleet-field-report.mjs:19-35` for its own view and `scripts/fleet-incident-evidence.mjs:260-306` for bounded reads. Leave the qualifier at `scripts/fleet-incident-evidence.mjs:219-257` intact. The queue already groups at `scripts/fleet-digest-worker.mjs:44-62`. At `scripts/fleet-digest-worker.mjs:87-100` suppressed classifications differ from that queue. Reusing the final answers would change the field report.

```text
@ qualifyView(sources, history, incoming, contracts) -> ordered qualifications
do:
  1. validate every record and preserve existing identity conflicts and timestamp checks
  2. append each validated item to an array under its exact incidentKey, retaining input order
  3. in the ledger only, build a set of incoming keys and retain the independent source signatures
  4. for each source in order, call the original qualifier on its own array or an empty array
  5. in the ledger clear currentScanComplete for absent incoming keys, even with valid old proof
  6. keep full inputs for hashing, ordering, suppression, persistence and aggregate computation
fail: any integrity failure -> keep original bytes, stop before append or current-view replacement
```

Fold grouping into the ledger's existing identity pass. Group the field report's already filtered input after validation. Keep no-contract early behavior, digest ordering and the write sequence at `scripts/fleet-recovery-ledger.mjs:547-557`. No change to keys, schemas, retained history, locking or outbox.

For each opened file keep the regular-file, no-follow, nonblocking and 2 MiB limit checks. Allocate observed size plus one. Loop through short reads, reject shrink or growth, check the exact digest and identity, and close on all paths. Retain the 100,000-entry cap, sorted processing, existing-file collision comparison and legacy rebuild at `scripts/fleet-incident-evidence.mjs:308-359`. Allocation totals measure requested bytes, not resident memory.

## Automated acceptance and stop

- Run `node --test --test-concurrency=1 scripts/fleet-incident-evidence.test.mjs scripts/fleet-recovery-ledger.test.mjs scripts/fleet-field-report.test.mjs scripts/fleet-incident-queue.test.mjs scripts/fleet-digest-worker.test.mjs scripts/fleet-digest-email.test.mjs`. Compare full qualification objects and each downstream serialized view with a fixed clock, including public redaction, journal digest and notification decision. No messages leave the fixture.
- Include absent contracts, no current source, equal timestamps in either order, revocation after success, conflicting identity, stale and incomplete records, incomplete collection, checksum mismatch, short reads, file growth, collisions and exact size boundaries. Preserve the last snapshot on projection failure. Verify corrected input in a new disposable output generation restores a readable digest.
- Add and run `node scripts/measure-qualification.mjs` (new). Use one warm-up pair then seven alternating pairs, `performance.now()`, grouping inside the timer, the same contracts and inputs, exact equality for every pair. Require no more than 24,000 combined grouping and qualifier filter visits at 1,000 × 12. Require at least 5× at 1,000 (audit 950 versus 143 ms) and 3× at 600 (374 versus 85 ms). Also report the full ledger and digest times including validation, I/O and serialization separately. Compare allocation totals on two reads of 1,000 small files with twice the sum of file sizes plus one byte per file per read. Old total was 4,194,306,000 bytes.
- Restore a full-list call, then remove the incoming-membership rule in separate disposable mutations. The work counter and missing-current tests must each catch their mutation. Run the common gates. Stop for acceptance with paired results, output hashes and the independent views. No real fleet, background worker, mail or manual check is needed.
