# Sutura

Verified repairs for failed GitHub Actions runs.

[![CI](https://github.com/juan294/sutura/actions/workflows/ci.yml/badge.svg?branch=develop&event=push)](https://github.com/juan294/sutura/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/sutura?logo=npm&logoColor=white&color=CB3837)](https://www.npmjs.com/package/sutura)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](../LICENSE)
[![CodeQL](https://github.com/juan294/sutura/actions/workflows/codeql.yml/badge.svg?branch=develop&event=schedule)](https://github.com/juan294/sutura/actions/workflows/codeql.yml)

Sutura checks whether a CI failure is reproducible, tests candidate fixes in isolated environments, and rejects changes that weaken verification. A verified fix can become a pull request with evidence for a maintainer to review.

<a href="https://chapa.thecreativetoken.com/u/juan294"><img src="https://chapa.thecreativetoken.com/u/juan294/badge.svg" alt="Juan González’s Chapa impact badge" width="100%" /></a>

## Get started

[Open the Case Lab](https://sutura-case-lab.vercel.app/) to inspect a recorded repair, refusal, or no-patch case. To assess a repository locally, run this from its checkout with Node.js 22 or later.

```bash
npx sutura assess . --json
```

Assessment checks repository fit. [Live repair](../docs/user-guide.md) has separate provider and setup requirements.

## Documentation

- [User guide](../docs/user-guide.md) for installation, setup, and troubleshooting.
- [Technical evaluation](../docs/evaluation/README.md) for the architecture, release benchmarks, and evidence limits.
- [Technical README](../README.md) for contributor setup, GitHub Action configuration, and offline evidence commands.
