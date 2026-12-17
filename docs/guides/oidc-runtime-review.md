# OIDC runtime dependency review

The macOS OIDC change in [PR #69](https://github.com/dadasco/kubecmdr/pull/69) added 61 runtime units and changed features on 10 others without adding package versions to Cargo.lock. Windows, both Linux targets and the browser module retained their existing graphs.

The approved Mac graph is now on main. The [trusted scanner](../../scripts/restrictions.mjs) compares the computed runtime graph for each target with the [approved SHA-256 digest](../../policy/runtime-graphs.json). The temporary source exception has been removed. Any future graph change requires separate review. The [macOS distribution hold](../open-source-policy.md#cargo-inventory-restrictions) remains in force.

## RSA review on 17 December 2026

The [RSA advisory](https://github.com/advisories/GHSA-c38w-74pg-36hr) concerns private-key operations. The reviewed application paths validate public keys and verify tokens. This limits the observed exposure but does not remove the affected package or authorize distribution.

| Target | Locked runtime path to rsa 0.9.10 |
| --- | --- |
| Apple Silicon desktop | [Local OIDC](../../crates/local/src/oidc/client.rs) directly validates public keys and uses openidconnect 4.1.0 for token verification. |
| Linux ARM64 and x86-64 servers | [Hosted Google sign-in](../../crates/server/src/oauth.rs) uses openidconnect 4.1.0 for token verification. |
| Windows x64 desktop and browser WASM | Neither runtime graph includes this RSA version. |

The [server test fixture](../../crates/server/tests/support/identity.rs) uses rsa 0.10.0 for signing. The [published openidconnect 4.1.0 manifest](https://docs.rs/crate/openidconnect/4.1.0/source/Cargo.toml) requires rsa 0.9.2-compatible versions. Updating only the local manifest would leave the transitive dependency on both Mac and Linux. [Upstream merged the RSA upgrade](https://github.com/ramosbugs/openidconnect-rs/pull/259). Verify the published package manifest before selecting a release.

## Direct RSA transition

The direct Mac RSA upgrade needs a one-time transition because the scanner runs from the trusted base. It accepts only the reviewed Mac graph when the candidate Cargo.lock, local manifest and graph pins match their exact SHA-256 values. The exception excludes Mac artifacts. The upgrade must remove the exception as it installs the new pin. No packages or distribution rights are approved by this transition.

The candidate adds rsa 0.10.0 without default features and crypto-primes 0.7.2, both already locked and approved. It changes features on block-buffer, crypto-bigint, digest, hmac and sha2. Both Linux graphs, Windows and WASM are unchanged. The transitive rsa 0.9.10 remains until a compatible official openidconnect release is available.

## Conditions for closing the review

The temporary development decision ends on **29 December 2026**. Reassess before that date. Keep the alerts open until the dependency is removed or updated and the result is verified.

1. With the locked dependencies available locally, reproduce the affected paths from the repository root.

   ```sh
   cargo tree --locked --offline --target aarch64-apple-darwin -p kubecmdr-desktop -e normal,build -i rsa@0.9.10
   cargo tree --locked --offline --target aarch64-unknown-linux-musl -p kubecmdr-server -e normal,build -i rsa@0.9.10
   cargo tree --locked --offline --target x86_64-unknown-linux-musl -p kubecmdr-server -e normal,build -i rsa@0.9.10
   ```

2. Review compatible registry releases for both clients and the direct Mac dependency. Verify checksums, attribution, transitive changes and all five graphs under the [dependency policy](../open-source-policy.md).
3. Recheck the resolved lockfile and target graphs for affected versions. Run local OIDC and hosted sign-in tests, including malformed keys, incorrect signatures, issuer, audience and nonce failures. Verify that both manifest and lockfile alerts have cleared before recording remediation.
