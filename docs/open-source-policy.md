# Third-party software policy

Dadasco sp. z o.o. owns this process. The [Business Source License 1.1](../LICENSE) governs kubecmdr. Third-party components keep their own terms. Maintainers review intake and distributions, security responders triage advisories and Dadasco refers uncertain rights to counsel.

## Before adding a component

In the PR record the purpose, upstream source, pinned resolution and integrity evidence, license text, maintenance status, transitive changes and known advisories. Include vendored code, icons, fonts, tools and build scripts. Identify which targets ship the component. Review compatibility and notice, source or redistribution obligations before acceptance. Hold unknown or conflicting terms for review.

## Inventory each distribution

| Input | Evidence to reconcile |
| --- | --- |
| npm | Compare package-lock.json and `npm ls --all` with shipped desktop and web bundles, separating development tools. |
| Cargo | Compare Cargo.lock and `cargo metadata --locked` with target features, linked Rust dependencies, native libraries and WASM. |
| Desktop | Inspect macOS app and DMG contents and Windows portable and installer payloads, including bundled runtimes and assets. |
| Server | Identify the final image by digest. Inventory base OS packages, linked libraries, server executable and embedded browser assets. Track build stages separately. |

For each artifact produce a software bill of materials with versions, provenance, licenses and hashes. Reconcile it against the actual payload. Package required copyright notices, licenses, attributions and any required source or offers with the distribution. Archive the reviewed inventory, notices and sign-off beside release evidence. Block distribution when obligations remain unresolved.

## Findings and review

Review advisories on dependency changes and daily under the planned checks. Triage scope and reachability, assign an owner, update or mitigate, retest and document closure. Use [private reporting](../SECURITY.md) for sensitive findings. Block unreviewed licenses and high or critical findings. A maintainer exception must record the specific component and versions, rationale, mitigation, approver, owner, expiry and follow-up. Reassess on changes or expiry. Exceptions cannot waive legal obligations.

Dadasco maintainers review this policy at least annually and after material distribution changes. Record the date, owner, inventory gaps, exceptions and corrective work in the review PR.
