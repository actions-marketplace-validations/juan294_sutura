# Public Dependabot fixtures

Captured from `juan294/gh-glance` on 2026-12-11. The pull request fixture retains the check names and states at capture time. The commit fixtures contain only Dependabot's metadata block. They omit changelog text, email addresses and signature trailers.

```sh
gh pr list --repo juan294/gh-glance --state open --author app/dependabot --json number,title,createdAt,headRefName,headRefOid,statusCheckRollup --limit 100 | jq '[.[] | .statusCheckRollup |= map(if .__typename=="CheckRun" then {__typename,name,status,conclusion} else {__typename,context,state} end)]' > gh-pr-list.json
gh api repos/juan294/gh-glance/commits/421c49c15db10276fff40ac4f3501dbbd21560a1 --jq .commit.message | sed -n '/^updated-dependencies:/,/^\.\.\.$/p' > commit-single.txt
gh api repos/juan294/gh-glance/commits/e62758485b339a036f48641ed4a641b7c0c89e33 --jq .commit.message | sed -n '/^updated-dependencies:/,/^\.\.\.$/p' > commit-group.txt
```

The stale-version fixture was captured on 2026-12-20 from the head commit of PR #194. It keeps the `Updates` line and the metadata block. The pull request installs ESLint 10.17.0 and its metadata names 10.16.0.

```sh
gh api repos/juan294/gh-glance/commits/d435d2865d08339607f60cce399380bc5f859d4a --jq .commit.message | sed -n '/^Updates `/p;/^updated-dependencies:/,/^\.\.\.$/p' > commit-stale-version.txt
```

PR #185 updates Ink. PR #193 updates two CodeQL action paths in one group. Offline tests wrap the captured fields in paginated GraphQL responses and supply synthetic rows for duplicate updates, pending checks, and an author with the wrong actor type.

The four engine fixtures were captured with Claude Code 2.1.345 on 2026-12-11 using Claude Max, the Haiku model, JSON output and temporary directories. The budget and schema-failure fixtures exited 1. The structured success and permission-denial fixtures exited 0. Session, credential-expiry and tool-call identifiers are redacted. The denial's response is shortened. The budget fixture used a $0.0001 threshold after the $0.01 probes completed below their threshold.
