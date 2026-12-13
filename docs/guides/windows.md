# kubecmdr for Windows x64

Run **Windows EXE** from GitHub Actions or push a version tag matching the package version, such as `v0.2.0`. Manual runs are available once the workflow is on the default branch. Download one of the two private artifacts from a successful run and extract the ZIP.

| Artifact suffix | File | Use |
| --- | --- | --- |
| windows-x64-portable | kubecmdr.exe | Run directly with Microsoft Edge WebView2 Runtime installed. |
| windows-x64-installer | kubecmdr-setup.exe | Run setup for your Windows account. Remove it later in Settings → Apps. |

Both builds are unsigned. Windows may show an unknown publisher warning. Only use artifacts from a trusted run. In PowerShell, open the extracted directory and check the file before running it. Substitute `kubecmdr-setup.exe` for the installer.

```powershell
$file = 'kubecmdr.exe'
$expected = (Get-Content "$file.sha256" -Raw).Split(' ')[0]
if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $expected) { throw 'Checksum mismatch' }
```

The two builds share settings in `%USERPROFILE%\AppData\Local\kubecmdr` and Google refresh tokens in Windows Credential Manager. Moving the portable executable does not move your profile.

## Verification

The job builds the shared WebAssembly model for Explorer tests, tests desktop code, checks the portable app architecture and startup, silently installs the package, compares the installed executable with the portable file and runs the uninstaller. The files must match byte for byte except for Tauri’s bundle marker, which can change from `UNK` to `NSS` during NSIS packaging. It uploads both executables and their checksums only after verification.

For an interactive check, open a trusted kubeconfig, confirm contexts load, then follow the [Google sign-in guide](google.md). Verify the default browser opens, sign-in completes and the account works after restarting. Forget the test account and verify it stays removed after restart.
