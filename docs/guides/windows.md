# kubecmdr for Windows x64

Sign in to GitHub with access to the private repository. Under **Assets** on the [v0.2.0 release page](https://github.com/dadasco/kubecmdr/releases/tag/v0.2.0), download one executable and its matching checksum into the same folder.

| Option | Download both files | Use |
| --- | --- | --- |
| Portable | `kubecmdr.exe` and `kubecmdr.exe.sha256` | Run directly with Microsoft Edge WebView2 Runtime installed. |
| Installer | `kubecmdr-setup.exe` and `kubecmdr-setup.exe.sha256` | Install for your Windows account. Remove it later in Settings → Apps. |

The original v0.2.0 release files are unsigned. Manual branch previews use a self-signed test certificate by default. Windows may show an unknown publisher warning. Open PowerShell in the download folder. For the installer, change the first line to `$file = 'kubecmdr-setup.exe'`.

```powershell
$file = 'kubecmdr.exe'
$expected = (Get-Content "$file.sha256" -Raw -ErrorAction Stop).Split(' ')[0]
if ((Get-FileHash $file -Algorithm SHA256 -ErrorAction Stop).Hash -eq $expected) {
    'Checksum OK'
} else {
    throw 'Checksum mismatch'
}
```

Run the executable only if PowerShell prints `Checksum OK`. If it fails, download both files again from the same release.

The two builds share settings in `%USERPROFILE%\AppData\Local\kubecmdr` and Google refresh tokens in Windows Credential Manager. Moving the portable executable does not move your profile.

## Verify a self-signed preview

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

For releases built with the signing workflow, verify the checksum above and run this second check on each EXE before opening it. Set `$file` to the file you downloaded. Compare the printed subject with the expected publisher from the release notes or your administrator. Stop if the subject differs, the signature is invalid or the timestamp is absent.

```powershell
$sig = Get-AuthenticodeSignature -LiteralPath $file -ErrorAction Stop
if ($sig.Status -ne 'Valid' -or $sig.SignatureType -ne 'Authenticode' -or !$sig.TimeStamperCertificate) {
    throw 'Missing or invalid timestamped signature'
}
$sig.SignerCertificate.Subject
```

## Build and verification

To build from source on GitHub, open [Windows EXE](https://github.com/dadasco/kubecmdr/actions/workflows/windows-exe.yml), select **Run workflow** and choose `main`. Manual **branch** runs produce `-self-signed-` previews by default. Clear the self-sign checkbox to produce an `-unsigned-` build instead. A pushed `v*` tag or a manual run selecting a tag requires an exact match to `v` plus the version in `package.json` and trusted signing. Missing configuration or a failed signature check stops the job before upload. Successful tag artifacts contain `-signed-`. From a successful run, download the artifact ending in `windows-x64-portable` or `windows-x64-installer`. Extract the ZIP before checking the checksum.

The workflow builds the shared WebAssembly model before running the Explorer and native tests. It checks the portable app’s architecture and startup, silently installs the package, compares the executables and runs the uninstaller. The files must match except for Tauri’s bundle marker (`UNK` to `NSS`). For signed builds, the workflow verifies the portable EXE, installer and installed app against the run’s test certificate or the trusted release publisher. Release signatures also require a timestamp. It then accounts for each app’s different PE checksum, certificate directory and appended signature when comparing bytes. Checksums cover the final download files. It uploads both executables and their checksums only after verification.

For an interactive check, open a trusted kubeconfig, confirm contexts load, then follow the [Google sign-in guide](google.md#google-sign-in-on-windows). Verify the default browser opens, sign-in completes and the account works after restarting. Forget the test account and verify it stays removed after restart.

## Configure release signing

Complete this setup before creating the next version tag. The workflow uses [Microsoft Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-signing-integrations) with SHA-256 Authenticode and an RFC 3161 timestamp. The signing key stays in Azure.

1. Create an [Artifact Signing account](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart), complete organization identity validation and create a **Public Trust** certificate profile. Record the regional endpoint and exact certificate subject as Windows displays it.
2. In GitHub, create the `windows-signing` environment. Allow only **tags** matching `v*`, protect tag creation and require release approval where available. Review the tagged code before approval. The separate `windows-preview` environment needs no signing access.
3. Create a Microsoft Entra application and grant its service principal **Artifact Signing Certificate Profile Signer** scoped to that profile. Configure [GitHub OIDC federation](https://learn.microsoft.com/en-us/azure/developer/github/connect-from-azure-openid-connect) for issuer `https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange` and subject `repo:dadasco/kubecmdr:environment:windows-signing`. Use the actual environment subject if your organization customizes OIDC. Do not federate the preview environment.
4. Under **Settings → Environments → windows-signing**, add the following environment variables. No client secret or certificate file is needed.

| Variable | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | Entra application client ID |
| `AZURE_TENANT_ID` | Entra directory ID |
| `AZURE_SUBSCRIPTION_ID` | Azure subscription containing the account |
| `SIGNING_ENDPOINT` | Account region endpoint, for example `https://eus.codesigning.azure.net` |
| `SIGNING_ACCOUNT` | Artifact Signing account name |
| `SIGNING_PROFILE` | Public Trust certificate profile name |
| `WINDOWS_SIGNER_SUBJECT` | Exact full Windows certificate subject, including attribute order and spacing |

Run the workflow on a matching version tag containing these changes. Confirm both signed artifacts pass verification and include the expected publisher subject in the release notes. The workflow uploads private artifacts only. Existing release assets remain unchanged.
