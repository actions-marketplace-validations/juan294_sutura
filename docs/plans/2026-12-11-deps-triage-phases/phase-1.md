# Phase 1: configuration, inventory and ready list

Plan: [Dependency triage](../2026-12-11-deps-triage.md). Dependency: none. Entry condition: owner acceptance of the plan. This phase reads GitHub and writes only under `.sutura/deps-triage/`. It runs no engine and creates no worktree.

## Outcome

`pnpm run deps:triage -- inventory` prints, for each configured repository, every open Dependabot update with its class (`routine`, `major`, `unclassified`), its pull request, the pull request's check state and failing check names, and whether it is `cooling`. The same data is stored as private JSON. This list is useful on its own: it shows which updates are ready for a local batch and which need work.

## Files

| File | Change |
| --- | --- |
| `.gitignore` | Add `.sutura/deps-triage/` next to the existing `.sutura` entries (`.gitignore:75-80`). This is the first commit of the phase, before any state file exists. |
| `scripts/deps-triage-config.mjs` | New. Load, validate and normalize the configuration. |
| `scripts/deps-triage-inventory.mjs` | New. Pure parsing and classification, plus two fetch functions that take an injected `gh`. |
| `scripts/deps-triage.mjs` | New. CLI entry with the `inventory` command, following `main(args, dependencies)` (`scripts/dogfood.mjs:854`) and the CLI guard (`scripts/evaluation-notify-macos.mjs:19`). |
| `scripts/deps-triage-config.test.mjs`, `scripts/deps-triage-inventory.test.mjs`, `scripts/deps-triage-cli.test.mjs` | New `node:test` files. |
| `scripts/__fixtures__/deps-triage/` | New captured fixtures from a public repository: `gh-pr-list.json`, `commit-single.txt`, `commit-group.txt`. |
| `docs/adoption/deps-triage-config.example.json` | New tracked example that uses `example/project` and names no fleet repository. |
| `package.json` | Add `"deps:triage": "pnpm --filter @sutura/core build && node scripts/deps-triage.mjs"`; append the three test files to `test:release-contracts` (`package.json:30`). |

## Configuration contract

The private file is `.sutura/deps-triage/config.json`. The tracked example is the checkable form of this contract, and the validation test reads the example.

- `schemaVersion`: `sutura-deps-triage-config-v1`.
- `worktreeRoot`: absolute path or `~/` path. Default `~/.local/state/sutura/deps-triage/worktrees`. It must not be inside any configured checkout or inside this repository.
- `minAgeDays` (default 3), `maxMajorsPerRun` (default 1), `budgets.routineUsd` (5), `budgets.majorUsd` (15), `budgets.dailyUsd` (30).
- `engine`: `bin` (default `claude`), optional `model`, `permissionMode` (default `dontAsk`), `allowedTools`, `disallowedTools`, `maxTurns`.
- `repositories[]`: `slug` (`owner/name`), `checkout` (absolute path), `integrationBranch`, optional `install` (argv array), `gates[]` (`name`, `command` as an argv array, `timeoutMinutes`), `env` (string map of synthetic values for gates and engine).

Commands are argv arrays and run without a shell. A documented gate such as `a && b` becomes two gate entries.

```
@ loadConfig(path) -> config
ctx: fs(read), git(remote get-url) through injected exec
pre: path is under .sutura/deps-triage/ or passed explicitly
do:
  1. parse JSON (fail names the file and the JSON error)
  2. validate schema, defaults, 1..50 repositories, unique slugs
  3. validate each checkout exists and its origin matches slug
  4. validate worktreeRoot is outside every checkout and this repo
br: if a repository fails step 3 -> mark blocked(checkout), keep the others
fail: schema error -> throw with file, key and cause
```

## Inventory

```
@ parseUpdatedDependencies(commitMessage) -> updates[]
ctx: none (pure)
pre: message is the pull request's head commit message
do:
  1. lookup the block between "updated-dependencies:" and "..."
  2. parse entries: name, version, dependency-type, update-type, group
  3. compute class: semver-major -> major; patch or minor -> routine
br: if no block -> parse "bump X from A to B" in the title; else unclassified
risk: block format is Dependabot's, pinned by two captured fixtures (E6)
```

```
@ buildInventory(repo, gh, now, minAgeDays) -> inventory
ctx: gh pr list (author app/dependabot, open), gh api commits/{sha}
pre: gh is authenticated for reads
do:
  1. lookup open pull requests with head SHA, branch, createdAt, checks
  2. lookup each head commit message
  3. parse updates; compute key ecosystem:name@version from the branch
  4. compute check state (green, red, pending) and failing check names
  5. compute cooling and eligible date from createdAt and minAgeDays
  6. write inventory JSON (private, atomic)
br: if the same key appears in two pull requests -> one update, both PRs listed
fail: gh error -> repository blocked(inventory) with the gh message
```

The stored inventory is `.sutura/deps-triage/inventory/<UTC date>/<owner>__<name>.json`, written with `writePrivateAtomic` (`scripts/fleet-incident-queue.mjs:85`).

## Work units

- **Unit 1a `[batch-eligible]`:** `deps-triage-config.mjs`, its test and the tracked example.
- **Unit 1b `[batch-eligible]`:** `deps-triage-inventory.mjs`, its test and the fixtures.
- **Unit 1c (integration owner, after 1a and 1b):** `.gitignore`, `deps-triage.mjs`, the CLI test and `package.json`.

## Tests (written first)

- Configuration: the tracked example validates; a missing key, a duplicate slug, a `worktreeRoot` inside a checkout, and an origin that does not match the slug each fail with a message that names the file and the key. A repository with a missing checkout is `blocked(checkout)` while the others load.
- Parsing (O-PARSE): the single-update fixture yields one `major` update; the group fixture yields the exact names, versions and classes of every entry. A message without the block falls back to the title; a title that does not match yields `unclassified`.
- Inventory (O-INVENTORY): from the captured `gh pr list` fixture and a fixed clock, every pull request appears once, a failing check appears by name, a pull request created one day before the clock is `cooling` with the correct eligible date, and a key present in two pull requests is one update.
- Failure: an injected `gh` that rejects produces `blocked(inventory)` with the error text, and the CLI exits non-zero only when every repository is blocked.
- Privacy (O-PRIVATE): files are written with mode 0600 in 0700 directories; `git check-ignore .sutura/deps-triage/x` succeeds (asserted by spawning git in the repository).

Fixtures are captured with the commands recorded in a header comment or sibling `README` in the fixture directory. The group fixture comes from a public fleet repository with an open grouped pull request. If none is open at implementation time, it is built from the single capture by documented edits and labelled synthetic in that README.

## Automated success criteria

Run sequentially and keep every status.

1. `node --test scripts/deps-triage-config.test.mjs scripts/deps-triage-inventory.test.mjs scripts/deps-triage-cli.test.mjs`
2. `gitleaks dir scripts/__fixtures__/deps-triage`
3. `pnpm run test:release-contracts`
4. `pnpm run typecheck`
5. `pnpm run lint`
6. `pnpm run ci:fast`
7. `git check-ignore -q .sutura/deps-triage/config.json`

## Manual success criteria

- With a private configuration that lists the three pilot repositories, `pnpm run deps:triage -- inventory` completes, and its pull-request count for each repository equals `gh pr list --author app/dependabot --state open` for that repository at the same time. This is a read-only check; the implementing session may run it.
- `git status --short` in this repository shows no file under `.sutura/deps-triage/`.

## Exit

Stop for acceptance. Record in the phase notes: the commit, the seven command results, the live inventory counts and their time, and any deviation from the configuration contract.
