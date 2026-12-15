# Troubleshoot a shared policy refresh

The App first posts a failing policy check on every open PR. If it cannot confirm all those writes, it stops before requesting reviews. A missing or ambiguous declaration, stale base, unavailable merge commit or incomplete CI keeps that PR blocked without a paid request. Check the current head’s **kubecmdr-policy** result even when the shared run succeeds.

An unexpected evidence or provider error still fails the shared run after the remaining reviews finish. Follow the [recovery procedure](review-operations.md#trust-boundaries-and-recovery). A green check on a different PR does not clear the incident.

## Check a blocked PR

1. Confirm the PR is ready, targets main and has a current merge commit. If main advanced, integrate it with a signed merge on the topic branch.
2. Check the [signed declaration](../../CONTRIBUTING.md#submit-and-review) on the latest commit. Only consent after checking all changed files for private information.
3. Wait for the three required CI checks on that commit. Check the App issuer and the reviewed commit before relying on any result.
4. If the shared run failed, inspect all affected PRs. Never bypass a failed check or retry a paid attempt to recover from an outage.
