# kubecmdr for Windows x64

Sign in to GitHub with access to the private repository. Under **Assets** on the [v0.2.0 release page](https://github.com/dadasco/kubecmdr/releases/tag/v0.2.0), download one executable and its matching checksum into the same folder.

| Option | Download both files | Use |
| --- | --- | --- |
| Portable | `kubecmdr.exe` and `kubecmdr.exe.sha256` | Run directly with Microsoft Edge WebView2 Runtime installed. |
| Installer | `kubecmdr-setup.exe` and `kubecmdr-setup.exe.sha256` | Install for your Windows account. Remove it later in Settings → Apps. |

Both builds are unsigned. Windows may show an unknown publisher warning. Open PowerShell in the download folder. For the installer, change the first line to `$file = 'kubecmdr-setup.exe'`.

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

## Build and verification

To build from source on GitHub, open [Windows EXE](https://github.com/dadasco/kubecmdr/actions/workflows/windows-exe.yml), select **Run workflow** and choose `main`. Pushing a new version tag matching `package.json` also starts the workflow. From a successful run, download the artifact ending in `windows-x64-portable` or `windows-x64-installer`. Extract the ZIP before checking the checksum.

The workflow builds the shared WebAssembly model before running the Explorer and native tests. It checks the portable app’s architecture and startup, silently installs the package, compares the executables and runs the uninstaller. The files must match byte for byte except for Tauri’s bundle marker, which can change from `UNK` to `NSS` during NSIS packaging. It uploads both executables and their checksums only after verification.

For an interactive check, open a trusted kubeconfig, confirm contexts load, then follow the [Google sign-in guide](google.md#google-sign-in-on-windows). Verify the default browser opens, sign-in completes and the account works after restarting. Forget the test account and verify it stays removed after restart.
