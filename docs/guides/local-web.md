# Open kubecmdr in a browser on your Mac

Build from the repository root after setting up the [web toolchain](../../README.md#build-the-browser-ui).

```sh
npm ci
npm run build:web
cargo build --locked --release -p kubecmdr-server
target/release/kubecmdr-server local
```

The release executable includes the web client. You can move it to another folder and run it without Node or Tauri. Local mode is the default on macOS and requires an interactive terminal. Only the random port on 127.0.0.1 accepts connections.

**Keep every launch link private. Anyone who opens it gains access to your entire local server profile, including eligible YAML edits under its active credentials.** Open the full link in a trusted browser within 60 seconds. The browser removes the fragment and exchanges it once for an in-memory tab credential. Press Enter in the terminal for each new tab or reload. Leave the terminal open. Ctrl-C ends all sessions.

## Choose a connection

Each startup option takes one trusted file. Supply any combination. Substitute paths to your own files.

```sh
target/release/kubecmdr-server local \
  --kubeconfig "$HOME/.kube/team" \
  --adc "$HOME/.config/gcloud/application_default_credentials.json" \
  --oauth-client "$HOME/desktop-client.json"
```

- **Kubeconfig** lists contexts from `~/.kube/config` and additional registered files. Select a context to connect. Use verified HTTPS with static bearer tokens or client certificates. Executable authentication is blocked.
- **ADC** displays the selected path before activation. With no saved selection it uses `GOOGLE_APPLICATION_CREDENTIALS` and then the standard gcloud location. Only `authorized_user` credentials work.
- **Google Sign-In** uses a [Desktop OAuth client](google.md). Allow pop-ups and complete authentication in the separate tab. Return to kubecmdr to select your cluster.

For [GKE history](google.md#cloud-monitoring-history), choose ADC or Google Sign-In. The local Rust server queries Cloud Monitoring and sends chart samples to the browser. Kubeconfig contexts use live Kubernetes readings.

The server remembers file paths and saved connections in its own local server profile under `~/Library/Application Support/kubecmdr/app.kubecmdr.local-server`. Google grants use a separate Keychain service from the desktop app. No cluster connects automatically.

Disconnect applies to one tab. Forget account removes that account and its saved connections across this server and stops its streams. External files stay intact. Other affected tabs clear on their next session check. A suspended tab may need a fresh launch link after ten minutes without requests.

## Edit resource YAML

Local browser sessions support [YAML editing](yaml-editing.md) with the selected connection’s Kubernetes permissions. The draft stays in the current tab’s memory. Copy any edits you want to keep before reloading or stopping the server. A new launch link starts a new session.

## Pod Files

Open **Files** on a Pod and enable it separately for each tab’s connection. Disconnect to end consent. The local server opens a WebSocket to Kubernetes with the connected user’s credentials. Review the [permissions, Linux tools and limits](../../README.md#pod-files) first. OAuth scopes stay unchanged. Fixed utilities can execute untrusted image code and expose mounted credentials in the browser. Cancelling a read closes the stream but the process may continue inside the container.
