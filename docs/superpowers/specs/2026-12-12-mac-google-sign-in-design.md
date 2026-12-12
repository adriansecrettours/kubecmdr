# Google Sign-In on macOS

## Goal

A new user clicks **Sign in with Google** on Connections, chooses an account in the default browser and grants access. The app opens the GKE cluster picker and lists the account on return to Connections. No user-supplied JSON is required in a configured release.

## Approaches

The user chose a bundled kubecmdr Desktop OAuth client. This requires a maintainer to register and supply a client once per distribution. Guided import would improve the missing-file error but still require every user to obtain a client. Keep imports under **Advanced** for custom deployments.

## Proposed behavior

- Supply the registered Desktop client to the native Mac build through release configuration. Keep client JSON out of source control, logs and the web UI. The distributed desktop client is public. Validate the configuration before publishing a DMG.
- Default to the bundled client on fresh installs. Honor an existing custom selection. Advanced lets users import a client or switch back to the bundled one. Show which is active.
- If the selected client is missing or invalid, show recovery instructions beside the button. Allow import in development builds without a bundled client. Never silently change clients.
- Keep the system browser, account chooser, existing scopes, PKCE, loopback callback, cancellation and Keychain storage. Restore each account with its original client and verify its client ID and Google identity. Changing the default affects future sign-ins only.
- Leave ADC, kubeconfig, saved clusters and both browser modes unchanged.

## Verification

Test default and custom sign-in, missing configuration, cancellation, account restoration after restart and client mismatch. Check release validation with synthetic configuration. Verify a fresh install and restart with the registered client before distribution.
