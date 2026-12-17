# Open an OIDC kubeconfig on macOS or Windows

In **Connections**, choose **Kubeconfig** and select a context from `~/.kube/config`. For another trusted file, use the desktop picker or start [local web](local-web.md#choose-a-connection) with `--kubeconfig FILE`. You can reopen a saved connection the same way as other clusters. Hosted mode has no access to these sources or sign-in controls.

## Check an existing kubeconfig

Find the selected context’s `context.user` and look for the matching name under `users`. In this example the context refers to `example-user`. The example omits credentials.

```yaml
users:
  - name: example-user
    user:
      auth-provider:
        name: oidc
        config:
          idp-issuer-url: https://issuer.example.org/tenant
          client-id: example-client
```

If your file already has this structure, open it as is. Leave **Save refreshed OIDC tokens to kubeconfig** unchecked to keep the file unchanged. An existing `id-token` under `config` can get you connected. Automatic renewal also needs a usable `refresh-token`. If access expires without one, [sign in or reload the file](#renew-or-recover-access).

## Troubleshoot a credential message

Check the wording before changing your kubeconfig. You do not need to convert a supported OIDC user to a static token.

| Message | What to check |
| --- | --- |
| **Use a static token or client certificate** | Check which executable is running. On Windows, use a [desktop build](windows.md#build-and-verification) that includes [PR #100](https://github.com/dadasco/kubecmdr/pull/100). For [local web](local-web.md), stop the old server, start the updated server and open its new launch link. Reloading the browser alone keeps the old server running. |
| **Use an OIDC user, static token or client certificate** | Check the selected context’s user against the [example above](#check-an-existing-kubeconfig). An `exec` entry that launches an OIDC plugin is unsupported. Ask your administrator for a native `auth-provider` configuration. For GKE, use [Google Sign-In](google.md). |

A JWT stored in `user.token` acts as a static credential. kubecmdr cannot refresh it. For automatic renewal, check the [OIDC registration](#check-the-registration) and refresh token.

## Check the registration

The `auth-provider.config` block accepts the following fields.

| Field | Purpose |
| --- | --- |
| `idp-issuer-url` and `client-id` | Required. Use the exact HTTPS issuer, including any tenant path, and the registered OIDC client ID. |
| `client-secret` | Only for a client registered with a secret. Keep the file private. |
| `id-token` and `refresh-token` | Optional. A usable ID token can connect immediately. A refresh token allows automatic renewal. |
| `idp-certificate-authority` or `idp-certificate-authority-data` | Optional issuer trust, as a PEM path or base64-encoded PEM. Supply at most one. |
| `extra-scopes` | Optional comma-separated scopes for browser login. kubecmdr requests `openid` and `offline_access` automatically. |

The cluster needs its own verified HTTPS endpoint and trust configuration. kubecmdr resolves relative CA paths beside the kubeconfig. When sharing with other clients, prefer an absolute issuer CA path or embedded CA data. In our [kubectl check](acceptance.md#native-oidc), a relative issuer CA depended on the working directory.

Use one authentication method per user. Mixed credentials and executable plugins are unsupported. kubecmdr never runs login commands from a kubeconfig. Listing contexts does not contact the issuer.

For **Sign in with browser**, register authorization code flow with PKCE S256 and a loopback redirect of `http://127.0.0.1:<port>/callback`. The client chooses a free port for each attempt. The provider must allow a variable port. Check that the displayed issuer is the one you expect before continuing.

## Renew or recover access

Renewal happens on demand, usually within 60 seconds of expiry. For a newly issued short-lived token, renewal waits until at least halfway through its remaining lifetime. Kubernetes receives the ID token. If the provider returns only a replacement refresh token, kubecmdr keeps it and asks you to sign in again.

- **Sign in with browser** opens your system browser only when selected. Complete the prompt and return to kubecmdr. The attempt expires after five minutes. **Cancel** or changing contexts ends it. If the provider issued no refresh token, expect to sign in again when access expires.
- **Reload kubeconfig** rereads the selected file. Use it after renewing with your usual tool, including when browser redirects are unavailable. Changed credentials take precedence over a private rotation.
- **Retry** after a temporary network problem. For issuer errors, check the exact issuer, client registration and CA with the administrator.
- **Retry save** after restoring secure storage or file access. Keep the app or local server running until the save succeeds. Quitting may lose a rotated credential held only in memory.

A sign-in or save notice leaves active watches and shells open. Choose the disconnect action in the notice when you are ready to recover. After a rejected refresh grant, automatic exchanges pause for those credentials in this host until you sign in or replace them externally.

An account or trust change can invalidate other connections. Reconnect those sessions explicitly. Check the cluster state before repeating an interrupted action. kubecmdr can retry a read once after an authentication rejection and never automatically repeats a mutation or shell upgrade.

## Decide whether to share tokens

By default, refreshed credentials stay private to the profile, file and user. macOS uses Keychain. Windows keeps a separate key for each record in Credential Manager and the encrypted record in the profile’s `oidc` folder under `%USERPROFILE%\AppData\Local\kubecmdr`. Both parts are required. If a save fails, restore access before retrying. Avoid moving or deleting either part.

The desktop and local server have separate profiles. If a provider invalidates a refresh token on use, kubectl or another profile may need a new sign-in.

To share future renewals, enable **Save refreshed OIDC tokens to kubeconfig** above the context list or in **Manage clusters**. The choice applies immediately to all OIDC users in that file for the current profile, including active connections on their next save. Other tools and profiles with file access can read the saved tokens. Secure storage access is still needed for private state. Enabling sharing does not copy an existing private rotation. Disabling it stops future writes. Existing tokens remain in the file. Removing a saved shortcut retains credentials.

Sharing requires an eligible user-owned file under `~/.kube/`. If sharing becomes unavailable after you enabled it, uncheck the same control to resume private renewal. On Windows this folder is `%USERPROFILE%\.kube`. When Windows assigns ownership to Administrators, sharing requires that group to be the process token’s default owner and the current user to have a separate full-control grant. Replacement must preserve the owner and access rules. Junctions, other reparse points and files encrypted with Encrypting File System (EFS) prevent sharing. Linked files, unsafe permissions and YAML that cannot be edited safely can prevent sharing. Protect the file and its backups. Independent tools can race during renewal. If a preference changes elsewhere, check the refreshed setting. If a file changes during a save, check the latest file before retrying or reloading. Avoid simultaneous writers because external tools may ignore the file lock.
