# OIDC runtime dependency review

The macOS OIDC change in [PR #69](https://github.com/dadasco/kubecmdr/pull/69) added 61 runtime units and changed features on 10 others without adding package versions to Cargo.lock. Windows, both Linux targets and the browser module retained their existing graphs.

The approved Mac graph is now on main. The [trusted scanner](../../scripts/restrictions.mjs) compares the computed runtime graph for each target with the [approved SHA-256 digest](../../policy/runtime-graphs.json). The temporary source exception has been removed. Any future graph change requires separate review. The [macOS distribution hold](../open-source-policy.md#cargo-inventory-restrictions) remains in force.

## Proposed Windows graph

The Windows x64 desktop candidate adds 62 runtime units for OIDC and public-key validation. Every addition matches the version and features of a unit in the Mac graph. Ten existing units gain features, including `Win32_Security_Authorization` in windows-sys 0.61.2 for Windows file protection. The 72 affected checksums in Cargo.lock match the dependency inventory. No package versions changed. The Mac, Linux and browser graphs retain their approved hashes.

The proposed `x86_64-pc-windows-msvc` SHA-256 digest is `5e32cc5b6a06338ed299f89c26ca213806f4e48b7eb3b6ee07ecf4cab6897508`. The current pin still blocks this graph. Reproduce the comparison with the [runtime graph procedure](../open-source-policy.md#cargo-inventory-restrictions) and review the Windows compiler records, payload, notices and advisory exposure before distribution. The proposal grants no approval.

## RSA review on 17 December 2026

The [RSA advisory](https://github.com/advisories/GHSA-c38w-74pg-36hr) concerns private-key operations. The reviewed application paths validate public keys and verify tokens. This limits the observed exposure but does not remove the affected package or authorize distribution.

| Target | Locked runtime path to rsa 0.9.10 |
| --- | --- |
| Apple Silicon desktop and proposed Windows x64 desktop and local server | [Local OIDC](../../crates/local/src/oidc/client.rs) validates public keys with rsa 0.10.0. Token verification still pulls in rsa 0.9.10 through openidconnect 4.1.0. |
| Linux ARM64 and x86-64 servers | [Hosted Google sign-in](../../crates/server/src/oauth.rs) uses openidconnect 4.1.0 for token verification. |
| Browser WASM | The runtime graph excludes this RSA version. |

The [server test fixture](../../crates/server/tests/support/identity.rs) uses rsa 0.10.0 for signing. The [published openidconnect 4.1.0 manifest](https://docs.rs/crate/openidconnect/4.1.0/source/Cargo.toml) requires rsa 0.9.2-compatible versions. The transitive dependency remains on macOS, Windows and Linux. [Upstream merged the RSA upgrade](https://github.com/ramosbugs/openidconnect-rs/pull/259). Verify the published package manifest before selecting a release.

## Direct RSA transition

The shared local client uses rsa 0.10.0 without default features for the public key check before token exchange. It keeps the 2048–4096 bit modulus range and limits the encoded exponent to five bytes. The trusted scanner again accepts only the pinned graph. The temporary transition from [PR #97](https://github.com/dadasco/kubecmdr/pull/97) has been removed.

The Mac graph added rsa 0.10.0 and crypto-primes 0.7.2, both already locked and approved. Features changed on block-buffer, crypto-bigint, digest, hmac and sha2. Both Linux graphs, Windows and WASM were unchanged. Wait for an official crates.io release of openidconnect that supports patched RSA before upgrading both clients.

## Conditions for closing the review

The temporary development decision ends on **29 December 2026**. Reassess before that date. Keep the alerts open until the dependency is removed or updated and the result is verified.

1. With the locked dependencies available locally, reproduce the affected paths from the repository root.

   ```sh
   cargo tree --locked --offline --target x86_64-pc-windows-msvc -p kubecmdr-desktop -p kubecmdr-server -e normal,build -i rsa@0.9.10
   cargo tree --locked --offline --target aarch64-apple-darwin -p kubecmdr-desktop -e normal,build -i rsa@0.9.10
   cargo tree --locked --offline --target aarch64-unknown-linux-musl -p kubecmdr-server -e normal,build -i rsa@0.9.10
   cargo tree --locked --offline --target x86_64-unknown-linux-musl -p kubecmdr-server -e normal,build -i rsa@0.9.10
   ```

2. Review compatible registry releases for both clients and the direct local dependency. Verify checksums, attribution, transitive changes and all five graphs under the [dependency policy](../open-source-policy.md).
3. Recheck the resolved lockfile and target graphs for affected versions. Run local OIDC and hosted sign-in tests, including malformed keys, incorrect signatures, issuer, audience and nonce failures. Verify that both manifest and lockfile alerts have cleared before recording remediation.
