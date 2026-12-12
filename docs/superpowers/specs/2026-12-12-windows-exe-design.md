# Windows desktop builds

Produce both a portable kubecmdr executable and a setup executable for Windows x64 so users can choose between running directly and installing the app.

## Approaches

A portable executable alone would omit installation and uninstall support. An installer alone would require installation before use. The user chose both. A single native Windows job can package the same release binary twice and keep the two downloads on the same version.

## Proposed build

Mirror the macOS workflow with manual runs and v* tags matching the package version. Run the desktop UI and relevant Rust tests on a Windows x64 GitHub Actions runner. Build the Tauri release app and NSIS installer. Upload two private, versioned artifacts, each containing its executable and SHA-256 checksum. Fail on missing outputs, incorrect architecture of the app, or failed checks. Leave signing and public release publishing out of scope.

The portable app requires WebView2 on the machine. Both forms use the same user profile and Windows Credential Manager for Google tokens. Use the Windows default browser for validated Google sign-in URLs. Keep Apple dependencies and Keychain behavior specific to macOS. Include a Windows icon and document download, runtime requirements and checksum verification.

## Verification

Check the workflow and run available local tests. On Windows, verify credential storage and retrieval with a disposable test entry, check app startup, and smoke-test installation and removal on the runner. Document any checks that still require an interactive Windows session. The implementer will choose the Windows bindings, build scripts and exact artifact names.
