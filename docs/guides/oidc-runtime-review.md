# OIDC runtime dependency review

The OIDC change in PR #69 adds dependency edges without adding package versions to Cargo.lock. On Apple Silicon it adds 61 runtime units and changes features on 10 others. Windows, both Linux targets and the browser module retain their existing graphs.

The [trusted scanner](../../scripts/restrictions.mjs) checks the computed Mac graph against an exact transition from the pre-OIDC pin. It also checks the candidate lockfile and all five proposed pins against independently recorded SHA-256 digests. A Mac artifact cannot use this transition. Any other change requires new review. Once the new pin is on main, the transition no longer applies. Remove the transition and its regression test after that update.

The [distribution restrictions](../open-source-policy.md#cargo-inventory-restrictions) remain in force. No new permission to ship Mac binaries is granted. The Mac client uses rsa 0.9.10 through openidconnect 4.1.0 to validate public keys and verify tokens. Review [the RSA advisory](https://rustsec.org/advisories/RUSTSEC-2023-0071.html) before distribution. The temporary development decision ends on 29 December 2026. Reassess it before that date. Do not treat successful inventory checks as security clearance.
