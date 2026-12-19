# Hosted kubecmdr

Run one Linux replica behind a private HTTPS reverse proxy. Each person signs in to Google to browse approved GKE clusters. Keep the service internal.

## Runtime dependencies

The Linux image runs a statically linked Rust server as UID and GID 65532. The build uses musl and embeds the Rust dependency inventory with cargo-auditable. The pinned Distroless Debian 13 static image supplies CA roots and timezone data. The [filtered runtime](../open-source-policy.md#exclude-media-types) omits media-types. The server embeds the HTML, JavaScript, CSS and WASM content types at build time. It has no shell or package manager. Use container logs and the external proxy test for diagnostics.

When updating the runtime, select the multi-platform manifest digest for the nonroot variant, rebuild the image and scan the final payload as well as both lockfiles. Review the build toolchain separately, including the statically linked C library. Keep the synthetic authentication and Kubernetes tests in the verification run.

## Build and verify locally

Use Docker with a running Linux engine, Node 24 and OpenSSL 3 or newer. The separate Rust integration harness also needs the [local Rust and WASM build tools](../../README.md) and a built dist/web directory. From the repository root run

```sh
docker version
npm ci
npm run build:web
node --test scripts/image.test.mjs
docker build -t kubecmdr:test .
node scripts/check-image.mjs kubecmdr:test
```

The build produces the web bundle and embeds it in the Linux server. The check creates disposable containers with no published ports or external network access. It copies in synthetic settings, checks rejection of an alternate issuer and loads the release assets over a local verified TLS connection. It checks the Google authorization URL without following it. The release service must reject synthetic session cookies.

The check then launches a separate Rust test build of the hosted router behind a loopback HTTPS proxy. A test-only signed OIDC exchange authenticates two users. A synthetic Kubernetes HTTPS server supplies discovery, list and watch responses. The harness verifies a real authenticated subscription, denial of the same handles to the other user and logout during streaming. Run `cargo test --locked -p kubecmdr-server --test hosted` for additional claim validation and expiry tests. These checks do not log in to Google or connect to a real cluster.

## Configure access

1. Point internal DNS for `kubecmdr.example.org` at the proxy and install a matching certificate trusted by users. Replace the example hostname consistently. Serve at the origin root.
2. Configure consent, APIs and permissions using the [Google access guide](google.md). Create a **Web application** OAuth client for this service. Register exactly `https://kubecmdr.example.org/oauth/callback` as its redirect URI. Include any nondefault HTTPS port in both the origin and redirect URI.
3. Copy [hosted.example.toml](../../deploy/hosted.example.toml) outside the repository. Set the canonical HTTPS origin without a trailing slash, client ID and exact allowlists for verified emails, project IDs and GKE endpoints. Use individual GKE DNS names ending in `.gke.goog` or IPv4 addresses. Include only intended endpoints. Each user still needs appropriate Google and Kubernetes permissions.
4. Set `trusted_proxy` to the single stable source IP the server actually sees on the proxy connection. Check routing and source NAT. Avoid any shared address through which other clients could impersonate the proxy. Keep the listener on port 8080.
5. Supply this configuration as key `hosted.toml` in ConfigMap `kubecmdr`. Have your secret manager populate key `client-secret` in Secret `kubecmdr-google` with the raw Web client secret only. The Deployment mounts these read-only at `/etc/kubecmdr/hosted.toml` and `/run/secrets/google/client-secret`. Confirm UID and group 65532 can read them. Keep secrets out of the build context, command line, browser and logs. Leave service account token mounting disabled. Never supply host credentials, ADC or kubeconfig.

## Enable YAML editing

Hosted YAML editing is disabled by default, including after an upgrade. To enable it, set `allow_yaml_edits = true` in the top level of `hosted.toml` and restart the server. Each patch uses the signed-in user’s existing Kubernetes permissions. Grant `get` and `patch` on the intended resources through your cluster’s access controls. Some resource types also require `get` on a specific APIService for server previews. If this lookup returns HTTP 403, eligible namespaced resources support local review with explicit confirmation. See the [YAML editing guide](yaml-editing.md) for details.

Patching a workload can restart or rescale it, change the code it runs and change what mounted data or workload credentials that code can read. Core Secrets cannot be edited. Enable editing only for deployments where these consequences are acceptable.

## Deployment and StatefulSet actions

**Before upgrading**, review existing Kubernetes grants. [Restart, Scale and Delete](../../README.md#deployment-and-statefulset-actions) use the signed-in user’s permissions even when `allow_yaml_edits` is false. No additional privileges are granted by the application. Keep permissions read-only for users who should only inspect workloads.

Review the following resources in the `apps` API group. Grant access only for the workload types and operations users need.

| Action | Required verbs | Deployment resource | StatefulSet resource |
| --- | --- | --- | --- |
| Restart | `patch` | `deployments` | `statefulsets` |
| Scale | `get`, `update` | `deployments/scale` | `statefulsets/scale` |
| Delete | `delete` | `deployments` | `statefulsets` |

The menu checks each action separately using Kubernetes `SelfSubjectAccessReview` for the specific name and namespace. A denied or unavailable check disables that action. The server repeats the write permission check on confirmation. Kubernetes authorizes each request.

Restart patches the pod template annotation. Scale updates the scale subresource with the version read when the dialog opened. Delete requires exact name confirmation in the UI and requests background cascading deletion. All three writes include the original UID to protect a replacement with the same name.

## Secret access

[Configuration → Secrets](../../README.md#inspect-a-secret) uses the signed-in user’s Kubernetes permissions independently of YAML editing and Pod Files. Restrict `list`, `watch` and `get` on Secrets by namespace. Even list and watch responses can contain full values. The host sends only summaries to the explorer and requires a separate authorized GET for each revealed key. Keep request and response body logging disabled at the proxy. The reveal response uses `Cache-Control: no-store`. Masking does not remove copies from the clipboard.

## Pod Files

Files is disabled by default. To permit it, set `allow_pod_files = true` at the top level of `hosted.toml` and restart the service. Each user must still enable Files for each active connection. Only allow access for trusted workloads. Image utilities execute inside the container and can expose mounted Secrets and service account tokens to the server and browser.

Interactive [Pod shells](../../README.md#pod-shells) are unavailable in hosted sessions, even when Pod Files is enabled.

The server uses the signed-in user’s existing credentials and unchanged OAuth scopes. Review [Kubernetes permissions and container requirements](../../README.md#pod-files) before enabling. Allow WebSocket upgrades from the **server to Kubernetes** for `pods/exec`. The browser continues to use the normal HTTP subscription route. Keep exec query strings, paths and response bodies out of logs. Forward disconnects promptly. Cancellation closes the transport but the remote process may continue.

## Volume browser

Hosted sessions support bound volumes only. Provision the [non-preempting PriorityClass](../../README.md#volume-browser-requirements) before enabling access. Hosted users cannot create it through kubecmdr. The allowlist does not enable temporary PVC creation or rebinding released volumes.

Disabled by default. Setting `KUBECMDR_VOLUME_ALLOWLIST` on the server attests that the storage, writers and admission controls for **each** cluster and namespace meet the [volume browser requirements](../../README.md#volume-browser-requirements). Keep the list empty unless you enforce them. Neither the Pod Files nor YAML setting is needed. Example Deployment environment entries for one trusted namespace and an optional verified mirror follow.

```yaml
env:
  - name: KUBECMDR_VOLUME_ALLOWLIST
    value: '[{"cluster":"projects/allowed/locations/europe-west1/clusters/test@https://example.gke.goog","namespace":"orders"}]'
  - name: KUBECMDR_VOLUME_IMAGE
    value: "registry.example.org/library/busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662"
```

Use the exact GKE resource name followed by `@` and its resolved HTTPS endpoint without a trailing slash. List DNS and IP endpoints separately if both are trusted. Existing project and endpoint restrictions and individual Kubernetes permissions still apply. Restart after changes. To disable, remove the allowlist or set it to `[]` and restart. Allow server-to-cluster WebSocket upgrades, forward disconnects promptly and keep exec URLs, paths and bodies out of logs. Users must allow same-origin pop-ups and keep the original tab open.

## Network and proxy

Use the [Deployment](../../deploy/deployment.yaml) and [ClusterIP Service](../../deploy/service.yaml) as examples. The local tag and pull policy require a preloaded image on the target node. For a managed environment use an approved image digest and the appropriate pull policy. Restrict inbound traffic with network policy to the dedicated proxy. Route requests to `http://kubecmdr:80` within the same namespace over a protected private network. Use TCP readiness checks since HTTP requests require the trusted proxy.

Preserve Host including any nondefault port, Origin, cookies and application headers. Overwrite any inbound X-Forwarded-Proto with a single `https` value. Forward paths and queries unchanged. Disable logging of query strings, cookies, headers and bodies, including error traces. OAuth callback URLs carry temporary credentials. Disable caching, compression and response buffering on streaming requests. Pass through disconnects promptly. Set idle timeouts above the 20-second heartbeat, for example 90 seconds. If YAML editing is enabled, configure every proxy and ingress layer to accept an 8 MiB request body on `POST /api/v1/yaml/review` and stream it upstream without request buffering or temporary files. Configure request streaming separately from response streaming. The app caps the draft itself at 1 MiB UTF-8 and retains its 64 KiB limit on ordinary calls and subscriptions.

An nginx location inside a dedicated TLS virtual host can use

```nginx
location / {
    client_max_body_size 8m; # Allows the YAML review route to receive its full request body.
    proxy_pass http://kubecmdr:80;
    proxy_http_version 1.1;
    proxy_request_buffering off;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Connection "";
    proxy_buffering off;
    proxy_cache off;
    gzip off;
    proxy_read_timeout 90s;
    access_log off;
}
```

Allow browser access to Google sign-in at `accounts.google.com`. Allow server DNS to trusted resolvers and outbound HTTPS on TCP 443 to

- `oauth2.googleapis.com`, `www.googleapis.com` and `openidconnect.googleapis.com` for token exchange, signing keys and identity checks
- `cloudresourcemanager.googleapis.com` and `container.googleapis.com` for discovery
- `monitoring.googleapis.com` for one-hour GKE graphs
- the approved GKE control plane endpoints for Kubernetes reads, permission checks, Deployment and StatefulSet actions and optional YAML edits

For private clusters verify DNS, routes, firewall rules and authorized source ranges from the server network. A route from the user's laptop alone is insufficient. Preserve TLS verification.

## GKE metrics

The server reads [Cloud Monitoring history](google.md#cloud-monitoring-history) using each signed-in user’s Google credentials. Check the Web OAuth consent configuration for `https://www.googleapis.com/auth/monitoring.read`. Users with older grants may need to sign in again. The selected connection fixes the project, location and cluster for every query.

If history fails for one user, [check their access](google.md#troubleshoot-gke-graphs). If all users are affected, also verify API enablement and outbound HTTPS from the server to `monitoring.googleapis.com`.

## Restarts and rotation

Keep one replica with the Recreate strategy. Configuration and the secret are read at startup. Restart after changes or rotation. Expect downtime and loss of all in-memory sessions, pending sign-ins, YAML drafts, reviews, watches and log streams. Users must sign in again, select a cluster and reopen streams. Tabs have independent selections within a browser session. Signing out ends the shared session.
