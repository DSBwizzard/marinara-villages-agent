# Marinara Agents compatibility and contributions

Villages is a standalone optional Marinara package. Follow the current upstream [AGENTS.md](https://github.com/Pasta-Devs/Marinara-Agents/blob/staging/AGENTS.md), [CONTRIBUTING.md](https://github.com/Pasta-Devs/Marinara-Agents/blob/staging/CONTRIBUTING.md) and [agent workflow](https://github.com/Pasta-Devs/Marinara-Agents/blob/staging/.github/agents/chai-workflow.md) when preparing a contribution. Recheck these live rules; this document is not a frozen substitute.

## Product engineering

Use the smallest focused change and existing Engine services. Package source owns its behavior. Keep supported modes, permissions, public capability API, Engine compatibility, entrypoints, storage lifecycle and restart behavior accurate. Never lower compatibility metadata to reach a stable catalog lane. The package definition and engine-boundary.json own our declared boundary; the builder/verifier check consistency and private-import prohibitions.

Regression proof should protect observable behavior and relevant failure cases. Do not create speculative layers, boilerplate or tests for instruction-only edits. Independent technical review covers material saving/privacy/spending/recovery/architecture work. Report actual coverage and remaining gaps; automated proof never becomes an invented manual verification.

## Local development versus the official catalog

This standalone source repository ignores generated bundles and ZIPs. Its CI prepares a reproducible package with source and archive identities. The official catalog repository instead commits generated payloads, manifests, ZIPs, locales and catalog entries together when payloads change. Rebuild these through upstream's owning builders; never hand-edit generated hashes or archives.

Before upstream submission, inspect the affected manifest, builder, payload and documentation as one unit. Check category, supported modes, permissions, Engine min/max, builtAgainst provenance, public APIs and install/update/restart/offline/uninstall behavior where relevant. The current source boundary uses public declarations/runtime exports only; the dynamic Engine image-style export and optional native image decoders need their separately identified runtime coverage, not a claim that source-only tests exercised them.

## Upstream submission

Local Villages development and staging approval cover this repository only. Obtain separate authorization before contacting upstream, pushing a fork branch or opening a PR. When contributing, check current issue ownership, upstream staging instructions and the PR template. Build generated catalog payloads through their owning builders, run the receiving repository's checks and record actual package lifecycle evidence.

Official staging requires Dottore Review, supplied by CodeRabbit or the documented fallback. Apply the current-head membership and outside-contributor approval rules and resolve required reviews. Human checklist items belong to the human who performed them. The owner separately authorizes an upstream staging merge. Only the upstream owner promotes main.
