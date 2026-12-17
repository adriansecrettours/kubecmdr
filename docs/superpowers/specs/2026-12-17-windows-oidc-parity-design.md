# Native OIDC on Windows and macOS

## Outcome and scope

A trusted kubeconfig with `user.auth-provider.name` set to `oidc` works the same way on Windows and macOS in both desktop and local web. The current [macOS behavior](../../guides/oidc.md) sets the baseline. Preserve existing macOS records, preferences and file formats. Keep static credentials and Google sign-in working. Hosted mode, Linux, executing kubeconfig plugins and releasing binaries are outside this change.

## Approaches

The maintainer chose one OIDC implementation with native integrations. Sharing the protocol and recovery logic gives both platforms the same fixes and test cases. A separate Windows implementation would isolate platform work but duplicate authentication and allow behavior to drift.

## Permanent parity requirement

Every new or changed feature must provide equivalent functionality, defaults, protections and recovery on Windows and macOS. Any difference requires the maintainer's explicit agreement before proceeding. Record the exact exception, scope and approval in the change and review evidence. Silence, missing test coverage and build limitations confer no approval. Native APIs can differ while delivering the same behavior.

Add this rule to AGENTS.md including review rules, CONTRIBUTING.md and the PR checklist. Require evidence for both systems. Reviewers flag platform gates that omit functionality or tests. Run shared behavioral tests on native runners for both systems on PRs and in release checks. Require a passing result from both before merge. Document any required branch protection configuration separately. This establishes the rule going forward without claiming an audit of every unrelated existing feature.

## Shared connection behavior

Enable the local provider, dependencies, host commands and capabilities together. Share parsing, issuer discovery, TLS and custom CA handling, validation, renewal, persistence decisions, session invalidation and UI. Remove macOS-only wording from common controls and errors. Leave platform gates at native boundaries.

- List contexts offline. Accept the same existing ID tokens, missing or rotated refresh tokens and sign-in-only configurations. Reject mixed credentials and exec as today.
- Renew on demand with the same timing and single-flight behavior. Keep the existing rules for grant rejection, rotation without an ID token, expiry and identity changes. Retry eligible reads once, never replay mutations or shell upgrades.
- Start browser sign-in only on request. Open the validated HTTPS URL with the default browser through a native API without a shell. Share PKCE, state, nonce, loopback callback, five-minute timeout, cancellation and stale-attempt checks.
- Preserve reload, retry, retry save and disconnect actions. Keep active watches and shells through notices subject to the same invalidation rules. Keep errors free of secrets.

## Private credentials

Keep desktop and local web profiles separate. Bind records to the same file, user and trust settings. External changes supersede private rotations. Preserve consent revision and grant generation checks across concurrent sessions and restarts.

Windows Credential Manager limits blob size. My proposed Windows adapter stores a random per-record key there and persists the full record under the user's private application data directory using authenticated encryption with a fresh nonce and bound profile and account identity. Use the existing cryptography library. Protect the directory and files with user access controls. Serialize updates and replace ciphertext atomically. Avoid key replacement during normal saves. Handle missing or corrupted state without accepting unauthenticated data or silently overwriting a pending rotation. Keep recoverable save failures in memory for retry. Never fall back to plaintext. Leave Google credentials and macOS Keychain storage unchanged.

## Optional token sharing

Default to private storage. Match opt-in and opt-out semantics for all users of one file per profile, including active connections. Only future saves write tokens. Keep private state even when sharing. Use one shared YAML editor and the same conflict checks.

Use a common cross-process lock per canonical file across both profiles. Handle Windows path aliases, case and Unicode without conflating distinct files. Preserve macOS locking. On Windows check ownership, effective permissions, directory and file identities using native handles. Restrict sharing to eligible user-owned files beneath the home .kube directory. Reject unsafe links, junctions, reparse points, hard links and unsafe YAML. Protect temporary files from creation, revalidate consent, identity, permissions and contents before atomic replacement, preserve access protections and clean up on failure. Refuse unsafe writes and offer the same recovery on both systems. Do not promise exclusion of independent external writers.

## Verification and delivery

- Run the same synthetic issuer and cluster scenarios on both systems for desktop and local server. Explicitly check that the expected suites execute on each runner. Cover selection, saved connections, renewal, browser flow, cancellation, errors, persistence across restart, profile isolation, concurrent access, changed trust and sharing. Exercise UI recovery and credential redaction.
- Add native tests for private storage including large records, interrupted saves, file protection, path aliases, substitution and lock contention. Verify default browser launch and real OS credential access with disposable synthetic data on each platform. Report missing native evidence and keep parity unverified until obtained.
- Check dependency policy and reviewed runtime graphs for every affected target. Preserve review and distribution holds. Run repository checks, update architecture, setup, acceptance and Windows guides and release notes. Do not publish or change external settings as part of this design.

The builder chooses module boundaries, native API calls, test fixtures and CI job structure within these constraints. If equivalent behavior cannot be delivered, stop and obtain explicit agreement before introducing a difference.
