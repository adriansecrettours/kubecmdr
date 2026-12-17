# Open kubecmdr in a browser on macOS or Windows

Build from the repository root after setting up the [web toolchain](../../README.md#build-the-browser-ui).

```sh
npm ci
npm run build:web
cargo build --locked --release -p kubecmdr-server
target/release/kubecmdr-server local
```

The release executable includes the web client. You can move it to another folder and run it without Node or Tauri. In Windows PowerShell, run `.\target\release\kubecmdr-server.exe local` after building. Local mode is the default on both systems and requires an interactive terminal. Only the random port on 127.0.0.1 accepts connections.

**Keep every launch link private. Anyone who opens it gains access to your entire local server profile, including eligible YAML edits under its active credentials.** Open the full link in a trusted browser within 60 seconds. The browser removes the fragment and exchanges it once for an in-memory tab credential. Press Enter in the terminal for each new tab or reload. Leave the terminal open. Ctrl-C ends all sessions.

## Layout preferences

The local server saves [sidebar and details settings](../../README.md#resize-and-restore-panels) in `layout.json` in the [server profile](#choose-a-connection). This file contains only the sidebar’s expanded state, its two widths and the details panel height.

Open a fresh terminal link after restarting the server. New tabs and browsers using the same server profile load the most recently saved layout, even on a different port. Existing tabs keep their current layout. A change updates only the setting you adjusted. Double-clicking a divider clears its saved size.

## Choose a connection

Each startup option takes one trusted file. Supply any combination. Substitute paths to your own files.

```sh
target/release/kubecmdr-server local \
  --kubeconfig "$HOME/.kube/team" \
  --adc "$HOME/.config/gcloud/application_default_credentials.json" \
  --oauth-client "$HOME/desktop-client.json"
```

- **Kubeconfig** lists contexts from `~/.kube/config` and additional registered files. Select a context to connect. Use verified HTTPS with [native OIDC](oidc.md), static bearer tokens or client certificates. OIDC browser sign-in starts only on request. Tabs share renewals and file preferences within the local server profile. Executable authentication is blocked.
- **ADC** displays the selected path before activation. With no saved selection it uses `GOOGLE_APPLICATION_CREDENTIALS` and then the standard gcloud location. Only `authorized_user` credentials work.
- **Google Sign-In** uses a [Desktop OAuth client](google.md). Allow pop-ups and complete authentication in the separate tab. Return to kubecmdr to select your cluster.

For [GKE history](google.md#cloud-monitoring-history), choose ADC or Google Sign-In. The local Rust server queries Cloud Monitoring and sends chart samples to the browser. Kubeconfig contexts use live Kubernetes readings.

The server remembers file paths and saved connections in its own profile under `~/Library/Application Support/kubecmdr/app.kubecmdr.local-server` on macOS or `%USERPROFILE%\AppData\Local\kubecmdr\app.kubecmdr.local-server` on Windows. The desktop app uses a separate profile for Google grants and [private OIDC records](oidc.md#decide-whether-to-share-tokens). No cluster connects automatically.

Disconnect applies to one tab. Forget account removes that account and its saved connections across this server and stops its streams. External files stay intact. Other affected tabs clear on their next session check. A suspended tab may need a fresh launch link after ten minutes without requests.

## Edit resource YAML

Local browser sessions support [YAML editing](yaml-editing.md) with the selected connection’s Kubernetes permissions. The draft stays in the current tab’s memory. Copy any edits you want to keep before reloading or stopping the server. A new launch link starts a new session.

## Pod Files

Open **Files** on a Pod and enable it separately for each tab’s connection. Disconnect to end consent. The local server opens a WebSocket to Kubernetes with the connected user’s credentials. Review the [permissions, Linux tools and limits](../../README.md#pod-files) first. OAuth scopes stay unchanged. Fixed utilities can execute untrusted image code and expose mounted credentials in the browser. Cancelling a read closes the stream but the process may continue inside the container.

## Volume browser

Review the [trust, admission and permission requirements](../../README.md#volume-browser-requirements) before confirming **Browse Files** on a PV or PVC. Allow pop-ups and keep the original tab and terminal open. The new window uses its parent session. No additional launch link or Pod Files consent is needed. Losing the parent connection ends access. Browser throttling can interrupt an idle window.

For [released volume recovery](../../README.md#browse-a-released-volume), confirm the target namespace and temporary binding separately. The namespace dropdown preselects `default` if active. Only proceed if the namespace is trusted. [Startup troubleshooting](../../README.md#troubleshoot-volume-startup) covers missing disks and pending cleanup.

For a verified image mirror, merge the [desktop image setting](../../README.md#volume-browser-requirements) into the local server’s own `profile.json` in the directory above while stopped. Alternatively, start with this override.

```sh
KUBECMDR_VOLUME_IMAGE=registry.example.org/library/busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662 \
  target/release/kubecmdr-server local
```

The environment overrides `volumeHelperImage`. Both values must be valid if supplied. If cleanup is pending, [check ownership and release](acceptance.md#verify-volume-cleanup) before assuming another mount can proceed.

## Pod shells

[Start a shell](../../README.md#pod-shells) from the Containers tab. Each page allows two connecting or active sessions so that HTTP connections remain available for navigation, logs and session checks. Exit or close a session to free a slot. Collapsing the dock keeps it connected. Other pages using the same server can share the browser’s connection pool.

Reloading the page ends the local session and clears terminal scrollback. If the shell is unavailable, check that the container is running and includes `/bin/sh`. For access errors, check Pod read access and `pods/exec` permissions with your cluster administrator.

## Port forwarding

In the Mac app or local browser, click a grey TCP port in **Pods** or **Network → Services**. Check the cluster, namespace and destination before choosing **Start forwarding**. Hosted browser and Windows desktop sessions do not offer this action.

For example, select Service port `80:30080/TCP` with target port `8080`. Set the local port to `8888` and choose HTTP. The green button shows `80:30080/TCP → :8888`. Open `http://127.0.0.1:8888` to reach port 8080 on the selected Pod. If 8888 is busy, leave the field blank for automatic assignment. HTTP and HTTPS choose the browser URL scheme. Select **TCP only** for other clients such as a database console.

The Rust host listens on `127.0.0.1` only. Other processes on the same machine can connect to that address. Use **Copy** for the exact address and port. If the browser blocks automatic opening, choose **Open** on the active forward.

The cluster identity needs permission to read the Pod (`get` on `pods`) and open a WebSocket on `pods/portforward`. The client sends a GET upgrade. For a Service, it also needs `get` on `services` and `list` on `pods` in the same namespace to resolve the selector. The cluster and any intervening proxy must allow the upgrade.

A Pod must be running. A Service must have a selector that matches a ready, running Pod. The forward uses the Service port and its target mapping, ignoring any NodePort. It stays pinned to one Pod. If that Pod is replaced or the mapping becomes invalid, start a new forward. **Active** means Kubernetes accepted the channel. The app does not probe the application. During **Reconnecting**, established streams can continue while new connections are refused for up to 30 seconds.

Use **Network → Port Forwards** to stop a listener and its open streams. Navigation and namespace changes preserve forwards. Switching clusters, disconnecting, signing out or stopping the server ends them. If a browser tab disappears without disconnecting, its session expires after ten minutes without requests plus up to 60 seconds for the cleanup sweep. Forwards are never restored.
