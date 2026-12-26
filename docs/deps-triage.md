# Local dependency triage

Dependency triage reads open Dependabot pull requests and prepares local Git candidates. The owner reviews the diff, integrates acceptable changes and controls publication. A failing check on a proposed update can be the correct result of a triage run.

## Set up the checkout

Use a permanent checkout for a scheduled installation. Install the workspace dependencies and build the core package with `pnpm --filter @sutura/core build`. The worker requires Docker and the digest-pinned Node image used by the controller. Inventory needs a signed-in GitHub CLI with read access to the configured repositories. The engine uses the signed-in Claude Max CLI.

Create `.sutura/deps-triage/` with mode 0700 and a regular `config.json` inside it with mode 0600. Start with `docs/adoption/deps-triage-config.example.json`. Set the repository slugs, absolute primary checkout paths, integration branches, install commands, verification commands and timeouts. Keep the configured worktree root outside all project checkouts. The repository environment field is for synthetic test values. Store private repository names and measurements in the ignored state directory.

For a repository with a `pnpm` install command, declare an exact version in the root manifest’s `packageManager` field (for example, `pnpm@11.28.6`). Each install worker uses the npm bridge to install and check that version on its executable work volume outside the checkout. Every gate can invoke the same `pnpm` executable.

Set `prismaEngineDownloads` to `true` only for an approved repository that needs Prisma's schema engine. The container uses a loopback mirror. The controller accepts reads for the Linux ARM64 OpenSSL 3 schema-engine archive and its checksums under the matching 40-character commit path on `binaries.prisma.sh`. The bridge rejects redirects. The default configuration permits only the npm registry.

For repositories that need offline build assets, set `workerImage` in the private repository configuration to the full `sha256:` ID of a trusted local image. Keep the image, its build recipe and the asset checksums available for repeat runs. The tool uses that image for the base control, engine and independent verification. A change of image requires fresh candidate qualification. The default is the pinned Node image.

## Run and inspect

Prefix each command below with `pnpm run deps:triage --`.

| Command | Effect |
| --- | --- |
| `inventory` | Read every configured repository and save dated inventories, including PR checks, exact update keys and cooldowns. The report shows local holds from one scan. Each run checks the ledger again under the lock before it starts work. |
| `status` | Show the current lock, safety halt, run states, ownership and retained worktrees. |
| `control --repo OWNER/REPO` | Run the configured install and full gate list against the fetched integration commit in the same Docker worker profile. The report records the base SHA, individual logs and cleanup. Engine usage is zero. |
| `run --repo OWNER/REPO` | Attempt the eligible routine batch, then up to the configured number of majors, oldest PR first. Candidates share one base. |
| `run --repo OWNER/REPO --class major` | Attempt eligible majors only. Use `--class routine` for the routine batch. |
| `run --repo OWNER/REPO --update KEY` | Select one version-specific key from inventory. Cooldown, owner holds and budget checks still apply. |
| `run --all` | Acquire one lock, track earlier candidates, process the configured repositories in order and save one pass summary. |
| `retry --repo OWNER/REPO --update KEY` | Clear the recorded attempt limit or decline for the exact key after owner review. |
| `finish RUN_ID` | Verify ownership and cleanliness, then remove the owned worktree and branch when the recorded tip permits removal. |
| `resume --reason TEXT` | Clear the safety halt after investigation. Record the explanation in local history. |

Dependabot can refresh a pull request to a newer version and leave the first version in its commit metadata. When no statement in the commit text confirms the metadata version and the text states one different numeric target, the inventory uses the stated version and derives the class from the stated change. A pull request title counts as a statement only when the metadata lists a single update. The inventory records the metadata value as `metadataVersion`. The update stays unclassified when the statements name different targets, when the stated change would lower a major update, or when the text states a major change for an update the metadata calls routine. Owner marks stay with the version key that received them, so a refreshed pull request starts without the marks of its earlier version.

Each run has `run.json`, `report.md` and available gate logs under `.sutura/deps-triage/runs/RUN_ID/`. The report lists each update, actual API-equivalent usage and changes outside manifests. For a `candidate-ready` run, inspect its exact commit and compare it with the recorded base using `git diff BASE_SHA CANDIDATE_SHA` in the consumer repository. Major candidates require human review. Two accepted candidates that change the same lockfile require a lockfile refresh during the second integration. Withheld work can be inspected from the private Git bundle. Its retained branch can still point at the base.

## Run states and recovery

| State | Action |
| --- | --- |
| `planned`, `worktree-created`, `engine-running`, `verifying` | Use `status` to see the current process or worker. Allow cleanup to complete. |
| `candidate-ready` | Read the report and diff. Integrate through the consumer's normal local procedure if acceptable. |
| `no-change` | Read the skipped, queued or dropped updates and their reasons. |
| `declined` | Read the decision file cited for this version. A new version is considered separately. |
| `needs-owner` | Two update failures, policy holds or drops exhausted the retry allowance for this update. Inspect both reasons before clearing it. |
| `infrastructure-hold` | Two consecutive engine reservations for this version ended in an infrastructure failure. Inspect both reasons, repair the setup and use the exact-key `retry` command to resume. The hold preserves any prior dependency failure. Base controls and preflight checks consume no allowance. |
| `interrupted` | Inspect the retained receipt. The next run reconciles verified resources. Use `finish` for an inspected worktree. |
| `blocked(checkout)`, `blocked(inventory)` | Check the path, origin, GitHub authentication and captured provider error. Other repositories can continue. |
| `blocked(engine-auth)` | Sign in interactively to the configured Claude Max account and verify `claude auth status`. |
| `blocked(budget)`, `failed(budget)` | Check the reservation and measured usage. An unknown cost holds the reserved allowance. A CLI stop setting can be exceeded by the final model turn. |
| `failed(permission-denied)` | Inspect the denied tool in the engine receipt. The configured execution boundary exposes only the assigned worker operation. |
| `failed(engine-output)`, `failed(incomplete)`, `failed(dirty-worktree)`, `failed(import)` | Check the engine receipt, frozen candidate, cleanup evidence and worktree before deciding whether to retry. |
| `failed(gates)` | Inspect each gate log and timeout. An unavailable worker is recorded separately from a check that returned a failure. The candidate stays withheld. |
| `held(policy)` | Review the mechanical checks and diff. Each hold counts toward the version’s two-attempt allowance and, for a red PR, the pilot’s effectiveness denominator. |
| `blocked(tracking)` | Check the recorded checkout, fetched integration ref and cleanup evidence for the candidate. The pass continues with the other repositories. |
| `failed(safety)`, `blocked(recovery)` | Inspect the halt, remote snapshots, process identity and worker ownership. Preserve uncertain resources. Resolve the cause before resuming. |

The planner skips each version-specific update covered by a waiting candidate. The inventory includes its run ID. A local integration appears as `awaiting-push` until the fetched remote branch confirms it. During that interval the tool keeps the candidate available for tracking and skips another engine attempt for the same key. Tracking follows the configured remote integration branch. It records `integrated-unchanged`, `integrated-modified` or `superseded` when the evidence supports the classification. A candidate older than seven days can be `stale` and remains available for review. A terminal tracking decision is frozen. A subsequent owner edit, dirty checkout or mismatched identity retains that resource for inspection.

## Schedule and pilot

Before enrollment, run the base control for each repository and diagnose any failing gates using its individual logs. A timeout on both the base and candidate leaves the candidate withheld. Keep the configured checks in force while investigating. Each of the three repositories must produce a live `candidate-ready` run. Enrollment checks the matching integration branch, candidate commit, Docker engine receipt and passing gate commands and saves the three qualifying run IDs.

Use `pilot start` to record three repositories, an immutable 21-day window, thresholds, budgets and an 88-day PR baseline. Use `pilot report` to inspect counts, times, spend and gaps over 48 hours. The interim report has no final verdict. The scheduled `run --all --pilot` visits only enrolled repositories and requires an open pilot window. Ordinary `run --all` visits all configured repositories. During the window, all manual and scheduled runs on enrolled repositories use the recorded pilot limits. At expiry, ordinary commands use the current configuration again. The immutable pilot record stays available for `pilot report`. A run admitted before expiry contributes its final status and usage once it finishes. Integrations still need evidence inside the window for credit. An interrupted run remains unresolved until recovery accounts for its resources. Unknown usage stays visible even after recovery. Review each pass in `.sutura/deps-triage/passes/`.

| Command | Effect |
| --- | --- |
| `schedule probe` | Run an authorized one-shot LaunchAgent probe with a $0.25 API-equivalent stop setting. Check the recorded exit and subtype. |
| `schedule install` | Install the daily LaunchAgent after a successful recent probe and explicit owner authorization. The default local time is 09:00. Configure `schedule.label`, `schedule.hour` and `schedule.minute` before probing. |
| `schedule status` | Inspect the installed job and its receipt. Check the recorded log paths when a pass is missing. |
| `schedule uninstall` | Remove the recorded owned job and plist after verifying their identity. |

If launchd cannot authenticate, sign in with `claude` and rerun `schedule probe`. The sealed launcher requires the CLI to identify an active Claude Max login. Anthropic also provides `claude setup-token` for unattended subscription authentication, but this launcher strips its environment variable. If interactive login cannot supply an authenticated launchd session, keep the schedule uninstalled. [Claude Code authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) A pass sends one macOS notification. Its outcome remains in the summary even if notification delivery fails.

The default pilot requires zero safety events (S1), at least 50% unchanged integration among distinct red-PR updates requiring work (S2), a mean cost of at most $10 per counted unchanged integration and total cost at most $150 (S3). The default daily stop setting is $30. Routine and major stops default to $5 and $15. Reservations are checked before each engine start. The owner records whether effort stayed within review, integration and push (S4). At the end, record the counts and decision in `docs/decisions/`. If S1, S2 or S3 fails, uninstall the schedule and finish the proven owned resources.

## Execution boundary

The trusted controller fetches, verifies and imports a frozen candidate. Dependency code, repair commands and verification gates execute as a non-root user in disposable workers with separate Git metadata, no host mounts or Docker socket, and networking disabled. A narrow bridge permits reads from the public npm registry. The worker's origin identifies the project and has a disabled push URL. Verification starts from the exported bundle and the controller checks the primary checkout and remote refs again. Concurrent changes in the primary checkout and unavailable remote observations are recorded separately from proven remote writes. Tool and infrastructure failures preserve the remaining attempt allowance. The infrastructure count starts with newly processed run receipts. Older ledgers did not record when the owner last cleared a key, so previously processed trials retain their recorded disposition. Historical counters can be cleared individually after owner review. The owner retains control of integration and publication. Remote snapshots establish the state at observation time. OS isolation and the restricted engine tool set enforce the runtime boundary between observations.
