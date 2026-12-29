# Phase 5: pause the fleet sandbox repair runs

Plan: [Dependency triage](../2026-12-11-deps-triage.md). Dependency: none on Phases 1 to 4. Entry condition: explicit owner authorization that names the repositories to pause (all active enrollments or a subset). This phase changes hosted repository settings. It has no product code.

## Why this is a separate, gated phase

Since 2026-10-30 the sandbox repair made 263 attempts and none reached repair search on v0.5.x (plan E2), while each attempt still uses CI minutes and, where it gets that far, sandbox time. The pause is the documented, reversible switch (plan E15). It does not delete anything, does not change a pin, and does not alter CI routing modes (`docs/user-guide.md:148`). The accepted research on admission remains available if the owner later decides to repair that path; resuming is one variable change for each repository.

What keeps running after the pause: the consumer workflow still starts on CI completion, and read-only inspection and finalization still run; only the repair job is skipped before repair credentials, providers or sandboxes are used (`README.md:533`). The fleet metrics collector keeps recording incidents.

## Procedure

1. **Record the starting state.** Run the fleet collector and save, for each enrolled repository, the monitor state and the current `SUTURA_DISABLED` value. On 2026-12-09 the collector showed 21 active and 1 disabled enrollment (plan E15).
2. **Prepare the change for each named repository.** Run `sutura pause --plan --workflow "CI" --repo <owner>/<name>` and keep the plan output and its digest. The command checks the admission guard and records the prior value (`packages/cli/src/setup.ts:183`). A repository where the command reports a blocker is left unchanged and listed.
3. **Apply.** Apply each reviewed digest with the `pause` command as the user guide describes. If the implementing session's permission system refuses the variable write, the session stops, gives the owner the exact command list, and the owner runs it. The session does not look for another way to set the variable.
4. **Verify.** For each paused repository, read the variable back and confirm the value `true`. Run the collector again and confirm state `disabled` with reason `repository-variable` (`scripts/fleet-dogfood-metrics.mjs:664-678`). After the next failed CI run in any paused repository, read that monitor run and confirm that the repair job was skipped.
5. **Record.** Write a decision record in `docs/decisions/`, named with the date of the pause and the suffix `-fleet-repair-paused.md`: the authorization, the count of repositories paused and left unchanged, the evidence in E2, what keeps running, and the resume procedure. Counts only; private repository names stay in the private notes under `docs/agents/`.

```
@ pauseFleetRepair(repositories, authorization) -> record
ctx: sutura CLI (pause --plan, pause), gh (read variable), fleet collector
pre: owner authorization names the repositories
do:
  1. lookup starting state for every enrolled repository
  2. compute a pause plan and digest for each named repository
  3. write the variable through the reviewed pause command
  4. validate by reading the variable and the collector state
  5. write the decision record
br: plan reports a blocker -> leave that repository unchanged and list it
fail: variable write refused -> stop; hand the exact commands to the owner
```

## Resume

For one repository: `sutura resume --plan --workflow "CI" --repo <owner>/<name>`, then apply the digest; or remove the variable, or set it to any value other than `true` (`README.md:533`). The decision record carries these commands.

## Automated success criteria

None; this phase adds no code. If the decision record is committed, `pnpm run ci:fast` runs before any push, as for every change.

## Manual success criteria (all owner-gated)

1. Every named repository reads back `SUTURA_DISABLED` as `true`, or is listed as unchanged with its blocker.
2. The collector reports each paused repository as `disabled` with reason `repository-variable`.
3. One later failed CI run in a paused repository shows the repair job skipped. Until such a run exists, this criterion is recorded as pending, not as passed.
4. The decision record exists and its resume commands were checked against `sutura resume --plan` output for one repository without applying it.

## Exit

Stop. Record the per-repository results in the private notes, the counts in the decision record, and criterion 3's status.
