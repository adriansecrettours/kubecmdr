# kubecmdr for Windows x64

[Build locally](#build-and-verification) with the Windows toolchain. If you already have the v0.2.0 preview files, [verify them here](#verify-v020). The [v0.2.0 release page](https://github.com/dadasco/kubecmdr/releases/tag/v0.2.0) retains the third-party notices and source materials.

## Google Sign-In

The next signed release after v0.3.1 will include a Google client in both the installer and the portable app. Existing downloads stay unchanged. See [how to sign in or recover from a missing client](google.md#google-sign-in-on-windows).

## Local OIDC in source builds

Use a trusted [OIDC kubeconfig](oidc.md) with the desktop app or [local web server](local-web.md). Credential Manager protects the keys for encrypted private records. For optional sharing, use a user-owned file under `%USERPROFILE%\.kube` with restricted access. Leave sharing off for EFS-encrypted files and paths through junctions.

If the app asks for a static token or client certificate, [check the running build and selected user](oidc.md#troubleshoot-a-credential-message).

Run the [native acceptance checks](acceptance.md#native-oidc) on Windows x64. The [Windows runtime graph](oidc-runtime-review.md#windows-oidc-source-review) is pinned for source builds. Distribution still requires separate artifact checks.

## Verify v0.2.0

**These Windows builds are self-signed for testing.** Windows may show an unknown publisher warning. The certificate expires on 13 March 2027 and the signatures have no trusted timestamp. Do not install the certificate as a trusted root.

The Windows downloads were rebuilt from [`e73a5c2`](https://github.com/dadasco/kubecmdr/commit/e73a5c22df60226e190b9a7ff17515957e38e32a) in [run 49105319517](https://github.com/dadasco/kubecmdr/actions/runs/49105319517). They replaced the unsigned files. The checksums for the self-signed builds do not apply to the earlier files. The tag and [macOS build](https://github.com/dadasco/kubecmdr/actions/runs/49091542643) remain at `856c3f0`.

| File | SHA-256 |
| --- | --- |
| `kubecmdr.exe` | `317c11cc377ed2f9c1574b1bd22fa1da953dabce9454a0b5dc34d141fa30af06` |
| `kubecmdr-setup.exe` | `ee422903b0d8321c688b364c3a358ab2dd2909da03932c8d62916e3e671ded2c` |
| `kubecmdr-preview.cer` | `86fd5e8a36f81a35805aab48ebb100a7843728fcf262e6021b643cbb408711f8` |

Open PowerShell in the folder containing the EXE, its matching checksum and the preview certificate. For the installer, change the first line to `$file = 'kubecmdr-setup.exe'`.

```powershell
$file = 'kubecmdr.exe'
$ErrorActionPreference = 'Stop'
$hashes = @{
    'kubecmdr.exe' = '317c11cc377ed2f9c1574b1bd22fa1da953dabce9454a0b5dc34d141fa30af06'
    'kubecmdr-setup.exe' = 'ee422903b0d8321c688b364c3a358ab2dd2909da03932c8d62916e3e671ded2c'
}
$expected = (Get-Content "$file.sha256" -Raw).Trim().Split(' ')[0]
$actual = (Get-FileHash $file -Algorithm SHA256).Hash
if ($actual -ne $expected -or $actual -ne $hashes[$file]) { throw 'EXE checksum mismatch' }
$cert = (Resolve-Path .\kubecmdr-preview.cer).Path
if ((Get-FileHash $cert -Algorithm SHA256).Hash -ne '86fd5e8a36f81a35805aab48ebb100a7843728fcf262e6021b643cbb408711f8') {
    throw 'Certificate checksum mismatch'
}
$signer = (Get-AuthenticodeSignature -LiteralPath $file).SignerCertificate
if (!$signer -or $signer.Thumbprint -ne [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($cert).Thumbprint) {
    throw 'Unexpected signer'
}
'File hashes and signer match v0.2.0'
```

Stop if any check fails. These checks confirm the exact files and signer without changing Windows trust settings.

The two builds share settings in `%USERPROFILE%\AppData\Local\kubecmdr` and Google refresh tokens in Windows Credential Manager. Moving the portable executable does not move your profile.

## Verify another self-signed preview

For internal testing only. A preview certificate does not establish a publicly trusted publisher. Windows may show **Unknown publisher** or a SmartScreen warning. Do not install the test certificate as a trusted root on your computer.

Each self-signed branch run uses a fresh 90-day certificate and includes only the public `kubecmdr-preview.cer` in both ZIP files. The temporary Windows runner deletes the private key after signing, trusts the public certificate during verification and removes that trust afterward. The preview has no trusted timestamp.

After checking the EXE checksum, compare the SHA-256 printed below with the **Preview certificate SHA-256** in the original Actions run summary. Check the embedded signer against the included certificate. Stop if either comparison fails. This identifies the preview signer without changing Windows trust settings.

```powershell
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new((Resolve-Path .\kubecmdr-preview.cer).Path)
(Get-FileHash .\kubecmdr-preview.cer -Algorithm SHA256).Hash
$sig = Get-AuthenticodeSignature -LiteralPath $file -ErrorAction Stop
if ($sig.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or $sig.Status -in 'HashMismatch','NotSigned') {
    throw 'Preview signature mismatch'
}
```

## Verify a signed release

For future releases signed with Microsoft Artifact Signing, compare the EXE hash with its matching checksum file and run this second check on each EXE before opening it. Set `$file` to the file you downloaded. Compare the printed subject with the expected publisher from the release notes or your administrator. Stop if the subject differs, the signature is invalid or the timestamp is absent.

```powershell
$sig = Get-AuthenticodeSignature -LiteralPath $file -ErrorAction Stop
if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or !$sig.TimeStamperCertificate) {
    throw 'Missing or invalid timestamped signature'
}
$sig.SignerCertificate.Subject
```

## Build and verification

Install Node.js 24.2 or newer, npm, stable Rust for MSVC, Visual Studio C++ Build Tools, the Windows SDK and WebView2 Runtime. In PowerShell, run these commands from the repository root.

```powershell
npm ci
npm run tauri build -- --no-bundle -- --locked
```

The local executable is `target\release\kubecmdr.exe`. It has no release signature.

### Maintainer builds

Desktop packaging is paused for source-only distribution. Once packaging is approved and enabled, open [Windows EXE](https://github.com/dadasco/kubecmdr/actions/workflows/windows-exe.yml), select **Run workflow** and choose `main`. Manual **branch** runs produce `-self-signed-` previews by default. Clear the self-sign checkbox to produce an `-unsigned-` build instead. For a manual tag rebuild, use [Versioned build](../../.github/workflows/versioned.yml) and select the tag. Both a pushed `v*` tag and a manual versioned build run the full suite before packaging. Each requires an exact match to `v` plus the version in `package.json` and trusted signing. Missing configuration or a failed signature check stops the job before upload. Successful tag artifacts contain `-signed-`. From a successful run, download the artifact ending in `windows-x64-portable` or `windows-x64-installer`. Extract the ZIP before checking the checksum.

The preview job inherits only `contents: read`. It runs without a deployment environment, cloud login or OIDC token permission. Only the versioned tag job uses `windows-signing` and requests `id-token: write`. Keep the old `windows-preview` environment empty and outside all cloud trust policies. Older refs may still request it. Avoid rerunning historical workflows.

Before restoring previews, review the workflow on the selected branch. On an authorized disposable repository, test both preview modes with no credentials. Check the runner permission summary and confirm that neither run creates a deployment or requests an OIDC token. Verify that only the approved tag path reaches the protected signing environment. Stop on any mismatch.

Branch previews build the shared WebAssembly model before running selected frontend and native unit tests. Versioned packages reuse the completed test results for that tag. Both builds check the portable app’s architecture and startup, silently install the package, compare the executables, launch the installed app and run the uninstaller. Each launch must open a window within 45 seconds. The Windows runner uses the system tar.exe to extract checksum-verified tools from ZIP and tar archives, even under Git Bash. The files must match except for Tauri’s bundle marker (`UNK` to `NSS`). For signed builds, the workflow verifies the portable EXE, installer and installed app against the run’s test certificate or the trusted release publisher. Release signatures also require a timestamp. It then accounts for each app’s different PE checksum, certificate directory and appended signature when comparing bytes. Checksums cover the final download files. It uploads both executables and their checksums only after verification.

For signed releases, test both the installed and portable apps in separate fresh Windows profiles because they share settings. Confirm **Sign in with Google** works without importing a file. Cancel once and retry using the [Google sign-in guide](google.md#google-sign-in-on-windows). Also check trusted kubeconfig loading and custom client import. Verify the default browser opens, sign-in completes and the account works after restarting. Forget the test account and verify it stays removed after restart.

## Configure release signing

The v0.3.2 tag did not publish Windows downloads. Its caller omitted the Google Desktop secret mapping, so the build stopped before signing. Preserve that tag. Use the corrected versioned workflow for v0.3.3 and later. The secret name in GitHub is `WINDOWS_RELEASE_DESKTOP_OAUTH_JSON`. The packaging process receives it as `KUBECMDR_DESKTOP_OAUTH_JSON`.

Complete this setup before creating the next version tag. The workflow uses [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations) with SHA-256 Authenticode and an RFC 3161 timestamp. The signing key stays in Azure.

1. With an approved Azure subscription, register `Microsoft.CodeSigning`, create an [Artifact Signing account](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) and complete organization identity validation in the Azure portal. Create a **Public Trust** certificate profile. Record the regional endpoint and exact certificate subject as Windows displays it.
2. Complete [branch and tag protection](branch-protection.md). Create the `windows-signing` environment and restrict deployments to **tags** matching `v*`. Disable administrator bypass and require the sole maintainer as the only reviewer. Leave **Prevent self-review** off so the maintainer must also approve deployments they initiated. After verifying these protections, add only the environment secret `WINDOWS_RELEASE_DESKTOP_OAUTH_JSON`. Use the same complete Desktop client JSON as macOS from its approved source. Never store Azure signing credentials here. Review the tagged code before approval. The environment restriction matters because the OIDC subject identifies the environment without naming the tag.
3. Create a dedicated Microsoft Entra application. From a trusted checkout, run `node governance/release-setup.mjs --federation` to print the proposed [federated credential](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect). Check issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange` and [immutable subject](https://docs.github.com/en/actions/reference/security/oidc) `repo:dadasco@206176390/kubecmdr@1493706001:environment:windows-signing`. If GitHub reports a different or custom subject, stop and review the change. After verifying tag restrictions, configure the credential and grant its service principal **Artifact Signing Certificate Profile Signer** scoped to that profile. Never federate `windows-preview`.
4. Under **Settings → Environments → windows-signing**, add the following environment variables. Azure signing requires no stored Azure client secret or certificate file.

| Variable | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | Entra application client ID |
| `AZURE_TENANT_ID` | Entra directory ID |
| `AZURE_SUBSCRIPTION_ID` | Azure subscription containing the account |
| `SIGNING_ENDPOINT` | Account region endpoint, for example `https://eus.codesigning.azure.net` |
| `SIGNING_ACCOUNT` | Artifact Signing account name |
| `SIGNING_PROFILE` | Public Trust certificate profile name |
| `WINDOWS_SIGNER_SUBJECT` | Exact full Windows certificate subject, including attribute order and spacing |

### Check signing while releases are locked

From a trusted checkout, run the following read-only check during laptop-only operation. Omit `--laptop-only` once hosted external builds resume.

```sh
node governance/release-setup.mjs --source-only --laptop-only --check-windows-signing "$POLICY_APP_ID" "$RELEASE_APP_ID"
```

This checks the GitHub OIDC subject, environment variables, presence of exactly the Google client secret by name, approval rules and tag filter while requiring all source-only restrictions. It neither requests a token nor signs a file. Standard source-only checks omit the optional signing inspection.

Independently compare the account endpoint, subscription, tenant, client and profile with Azure. Require an active Public Trust profile and match its active certificate subjects to WINDOWS_SIGNER_SUBJECT. Check the dedicated app has no passwords or certificate credentials, exactly the intended federation and only a profile-scoped signer grant. Stop on any mismatch.

### Production verification

Before production signing, run `node governance/release-setup.mjs "$POLICY_APP_ID" "$RELEASE_APP_ID"` from the trusted checkout. This full check requires read access to environment settings, variables and Actions OIDC configuration. Verify the GitHub subject, deployment restrictions and required variables. Independently confirm the Microsoft Entra trust and signer permissions. The source-only check cannot clear this step.

Run **Versioned build** on a matching version tag containing these changes. Confirm both signed artifacts pass verification and include the expected publisher subject in the release notes. Treat uploads as public distribution. [Anyone signed into GitHub with repository read access can download workflow artifacts](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts). Obtain distribution clearance before dispatch, even if the GitHub release stays in draft. Existing release assets remain unchanged.
