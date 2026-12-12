# kubecmdr for macOS and WebAssembly

Approved design · 12 December 2026 · [Implementation plan](../plans/2026-12-12-kubecmdr.md)

## Purpose and decisions

kubecmdr lets a developer open a local Mac app or a browser, connect to a Kubernetes cluster and inspect running workloads without installing Kubernetes or cloud command-line tools. Freelens is the reference for the workflow. The first release is useful when a developer needs to find a failing Pod, inspect its configuration and follow its logs.

The user chose Rust and Tauri, direct API access, a modular monolith, and Google Kubernetes Engine (GKE) support from the start. Both Google Sign-In and existing Application Default Credentials (ADC) are required on macOS. A second build must run in a browser using Rust compiled to WebAssembly. The long-term goal is a management client that can later support plugins.

The approved first release includes the following scope, frontend stack, credential support and defaults.

## What counts as a working first release

A developer can select a GKE cluster, find an unhealthy Pod, read its YAML and follow its container logs in each of the three modes. Changes to a running workload appear without a manual refresh when the account can watch resources. Switching accounts or clusters never shows the previous selection's data. Every mode enforces read-only Kubernetes access in Rust. No mode invokes external CLIs for cluster discovery, authentication or resource access.

## Approaches

| Approach | Benefit | Cost |
| --- | --- | --- |
| **Modular monolith, selected** | One app with separately testable Rust crates. Built-in providers can evolve independently of the UI. | Runtime extensions will need a separate contract and isolation design later. |
| Plugin-first | Third parties could add providers or views early. | Requires a stable SDK, permissions and sandbox before the resource model has settled. |
| Rust daemon and desktop client | Sessions could survive closing the app and serve other clients. | Adds a service lifecycle, installation work and a separate local authentication boundary. |

The selected approach keeps the first installation self-contained and leaves room to turn proven interfaces into extension points.

### Browser deployment approaches

The user selected **both local and hosted browser access**. One Rust server binary serves the same WASM bundle in two explicit modes. Local mode reuses credentials on the Mac and requires a running process. Hosted mode works from another machine and adds identity, session isolation and deployment responsibilities. A static-only site was considered and excluded because direct API calls depend on cluster CORS policy and browser certificate trust, and would limit local authentication.

## First release

Deliver a locally built `kubecmdr.app`, a local web server and a deployable server image. Opening the desktop app from Finder must work without a running server, a terminal session or a pre-existing kubeconfig. Show available connections and an Add cluster action. Never connect to a cluster until the user selects it. Start with one desktop window. Allow one active cluster per window or browser tab. Separate tabs may inspect different clusters concurrently.

| Mode | Entry point | Authentication | Connection lifetime |
| --- | --- | --- | --- |
| Desktop | Finder launches Tauri with in-process Rust | Google Sign-In, local user ADC, kubeconfig | Multiple accounts and saved connections on this Mac |
| Local browser | User starts the server on this Mac and opens its single-use link | Same three sources through the local Rust host | Saved local connections, new browser session on launch |
| Hosted browser | User visits a configured HTTPS origin | Individual Google Sign-In for GKE | One Google identity per session, connections held in memory |

### Browser build

Ship browser assets including a Rust `.wasm` module built for [wasm32-unknown-unknown](https://doc.rust-lang.org/rustc/platform-support/wasm32-unknown-unknown.html). Share the resource explorer and compile the same Rust resource models, status computation, filtering and watch reconciliation for native and browser use. The browser must execute this module during normal resource browsing. Keep Tauri, Keychain, native networking and filesystem dependencies out of the browser build. Provide separate adapters for desktop commands and web requests. Both targets must use APIs directly without shelling out to any CLI.

The browser must support connecting to GKE, selecting a namespace, listing resources, receiving live changes, viewing YAML and following Pod logs. The desktop credential and transport details below apply to the native host. A browser cannot silently open the user's local ADC file or Keychain. Direct cluster requests require [CORS permission from the API server](https://kubernetes.io/docs/reference/command-line-tools-reference/kube-apiserver/) and [browser-trusted TLS](https://docs.rs/reqwest/latest/reqwest/#wasm).

### Shared web server

Serve the assets and a versioned API under the same origin. Use JSON for connection, discovery, listing and detail requests. Use cancellable HTTP response streams with newline-delimited JSON for watch updates and Pod logs. The server owns Kubernetes pagination, watch recovery and credentials. Send snapshots and ordered changes to the WASM module for display. Rebuild the view from a fresh snapshot after a browser transport interruption. Release upstream subscriptions on cancellation, disconnect, expiry or logout. Bound queues and terminate a slow stream with a clear resync indication.

Each tab has its own connection and subscription handles. Authorize every handle against the requesting session, including streamed reads. Isolate active access tokens, resource snapshots, caches and log buffers per session. Disable cross-origin API access. Serve sensitive responses with `Cache-Control: no-store`. Validate the expected host and [request origin](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) and require a session-bound anti-forgery token on state changes. Handle OAuth callbacks separately using their bound state. Keep cloud tokens out of JavaScript, WASM, URLs and logs.

### Local browser mode

Make local mode the default. Bind exclusively to `127.0.0.1` on a random available port. Refuse non-loopback configuration. Provide a launch URL with a short-lived, high-entropy single-use fragment. Remove it from history immediately and exchange it through a same-origin POST for a random session credential held in browser memory. Require that credential on every API request. A fresh tab or reload needs a new launch link. Provide a way to issue another link locally. Never accept unauthenticated calls based on loopback access alone.

Use the Mac user's Keychain and native OAuth callback flow. Use default local files or paths supplied by the operator at startup. The browser may select known source IDs but cannot submit arbitrary server file paths. Keep local server settings and Keychain entries distinct from the desktop app so either can be stopped or reset independently. Stopping the foreground server ends all local browser sessions.

Local mode is for one Mac user. Treat each launch link as access to that user's entire local server profile and warn against sharing it. New sessions can select saved connections without signing in again while their Keychain grants remain valid. Resolve each selection on the host and never return stored credentials to a tab. Disconnect affects just the selected tab. Forget account warns the user, removes that account from the local server profile and invalidates its connections and streams in every local server tab.

### Hosted browser mode

Require explicit hosted mode, one configured external HTTPS origin, a [Google web OAuth client](https://developers.google.com/identity/protocols/oauth2/web-server), a server-side client secret and an operator allowlist of verified Google email addresses. Fail closed on missing configuration. Use the authorization code flow with an exact registered HTTPS callback and a single-use state tied to the initiating browser. Validate issuer, audience, signature, expiration and nonce on the ID token. Require a verified, allowed email and use the Google subject as the identity key. Use each user's own delegated access for GKE. Disable local file providers, host ADC, instance credentials and Kubernetes service account fallback.

After sign-in rotate to an opaque [session cookie](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) with the `__Host-` prefix, Secure, HttpOnly, SameSite=Lax and Path=/. Store tokens only in server memory for this session. Use a refresh token if issued, otherwise request sign-in again on expiry. Set an eight-hour maximum session lifetime. Logout, expiry and server restart invalidate handles, clear tokens and end streams. Clear displayed data when a session ends. Sign in again to change accounts.

Start with one server replica behind an HTTPS reverse proxy that supports streaming. Document DNS, trusted proxy configuration, allowed Google and cluster egress destinations, private endpoint routing from the server and secret injection. Allow only operator-approved GCP projects and cluster endpoints in hosted mode. Reject redirects to other destinations. Do not mount host credential files or automatically mount a service account token. Multi-replica session storage and persistent hosted profiles are deferred.

### Connect through Google Cloud

1. Choose Google Sign-In or, in local modes, local ADC. Identify each connection by account, project ID, location and cluster name. Allow a local display name. Never merge clusters on name alone.
2. Search accessible active projects with the paginated [Resource Manager API](https://docs.cloud.google.com/resource-manager/reference/rest/v3/projects/search). Also allow direct project ID entry when project discovery is unavailable.
3. Use the [GKE list API](https://docs.cloud.google.com/kubernetes-engine/docs/reference/rest/v1/projects.locations.clusters/list) with `projects/{project}/locations/-` to show regional and zonal clusters, location and status. Indicate partial results if locations are missing. Allow a known location and cluster name when listing is denied.
4. On selection, [get the cluster](https://docs.cloud.google.com/kubernetes-engine/docs/reference/rest/v1/projects.locations.clusters/get) and build a Rust client in memory. Use the enabled IP endpoint with the cluster CA or a supported DNS endpoint with public CA validation. Prefer an enabled DNS endpoint when available to this client. Offer an explicit choice when both are available. Private endpoints require an existing network route. Never change cluster networking or silently switch endpoints.
5. Send the Google access token only to the appropriate Google APIs and the verified GKE endpoint for that connection. Never attach it to an arbitrary kubeconfig server. Keep the user's kubeconfig untouched.

**Access requirements.** Document `resourcemanager.projects.get` for project discovery, `container.clusters.list` for cluster discovery, `container.clusters.get` for connection details and `container.clusters.connect` for [DNS endpoint access](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/latest/network-isolation). Discovering a cluster does not guarantee permission to read workloads. Respect the effective IAM and Kubernetes RBAC permissions on each request. When a namespace or resource is denied, keep navigation and cluster selection available.

**Local Google Sign-In.** Use a registered [Desktop OAuth client](https://developers.google.com/identity/protocols/oauth2/native-app), the system browser, authorization code flow with PKCE S256, random single-use state and a short-lived listener on a random loopback port. Validate the callback and close the listener on completion, cancellation or timeout. Request offline access. Keep the local web app open while sign-in completes in a separate tab.

**Google scopes across modes.** Start with `openid`, `userinfo.email` for [GKE identity](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/api-server-authentication), `cloud-platform.read-only` for project search and `container.read-only` for cluster discovery. Verify the permissions with a real GKE account. OAuth scopes alone do not enforce read-only Kubernetes access.

If these scopes are insufficient, identify the failing operation and show an actionable error. Preserve working paths such as manual project entry. Do not automatically widen consent. Record a blocked GKE acceptance check when a required path fails. Any broader OAuth grant requires a separate design decision. Existing ADC may already have wider scopes and remains subject to the same Rust read restrictions.

The local build guide must explain desktop client registration, consent and test users, enabling the Cloud Resource Manager and Kubernetes Engine APIs, and importing the desktop client configuration from a user-selected file. Treat desktop clients as public clients. Keep personal configuration out of source control. Missing OAuth setup must leave ADC and kubeconfig usable.

**Existing ADC.** Support local `authorized_user` JSON. Resolve an explicitly selected file first, then `GOOGLE_APPLICATION_CREDENTIALS` when present, then [the macOS default file](https://docs.cloud.google.com/docs/authentication/application-default-credentials) at `~/.config/gcloud/application_default_credentials.json`. Show the source before connecting. Finder launches may lack shell environment variables. Never silently fall back after an invalid explicit selection. Read the file in Rust, refresh over HTTPS using Google's token service and respect the configured quota project where applicable. Do not copy or overwrite the credentials. Reject unsupported credential types with guidance to use Google Sign-In. Service account keys, impersonation, federation, metadata-server discovery and executable credential sources are deferred.

**Local account identity.** For both local Google credential paths, verify the Google subject through [Google's UserInfo endpoint](https://developers.google.com/identity/openid-connect/openid-connect) before first use and whenever loading credentials from disk. Bind a saved connection to the stable Google subject (`sub`) and credential source. Use email only for local display. If a replacement ADC file belongs to another account, stop before discovery or cluster access and offer to add that account separately. If identity cannot be verified, offer retry or Google Sign-In. Never silently reassign a connection.

**Session lifecycle.** In local modes keep app-owned refresh tokens in macOS Keychain per account. In all modes keep access tokens in Rust host memory. Refresh before expiry, share concurrent refreshes only within the same session, account and credential source, and retry an unauthorized request once. If refresh fails, explain when a new sign-in is required. Disconnect cancels the selected connection's streams and clears its state. In local modes Forget account also removes associated app-owned credentials and saved connections, leaving external files alone.

### Connect through kubeconfig in local modes

Offer `~/.kube/config` plus a native file picker in the desktop app or a startup file option for the local web server. List contexts locally and honor the selected context's namespace, defaulting to `default`. Support bearer tokens and client certificates with embedded or file-based CA material. Only open trusted files selected by the user or referenced by the chosen context. Require verified HTTPS. Reject insecure TLS, `exec` and unsupported auth providers **before** creating a client. Direct users with GKE exec contexts to the Google Cloud flow. Never run `kubectl`, `gcloud`, `gke-gcloud-auth-plugin`, a shell or a credential subprocess.

### Browse resources

```text
Cluster [dev-eu]    Namespace [payments]    Search [api]    Live
Workloads       Pods            Ready   Status              Restarts
  Pods          api-7d9         0/1     CrashLoopBackOff    4
  Deployments   api-84c         1/1     Running             0
Network         ----------------------------------------------------
  Services      api-7d9   Overview | YAML | Events | Logs
```

- Start on Pods. Offer namespace selection, All namespaces and manual namespace entry when namespace listing is forbidden. Cluster-scoped views ignore that filter. Always display the active cluster and applicable namespace.
- Provide dedicated lists for Pods, Deployments, StatefulSets, DaemonSets, Jobs, CronJobs, Services, Ingresses, ConfigMaps, persistent volumes and claims, Nodes, Namespaces and Events. Use Kubernetes discovery for a generic browser of other listable resources including custom resources. Exclude subresources from this browser. Exclude core Secrets entirely in this release, including through generic requests.
- Show name, namespace where applicable, age and kind-specific health where available. Support sorting, name filtering, manual refresh and a clear distinction between loading, empty, forbidden, disconnected and stale results.
- Selecting an object opens its overview, read-only YAML and related events where available. Match events by object UID. Pods also offer container selection, the last 200 log lines and follow/stop. Bound the visible log buffer and clear it on selection change. Treat manifests, events and logs as potentially sensitive, untrusted text.
- Fetch paginated lists for the active view and watch from the list resource version. Reconnect with bounded backoff and jitter, and relist after an expired version. Mark stale rows until recovery. When watch is forbidden, leave the list usable with manual refresh. Cancel obsolete streams and discard late messages on every context, namespace or resource change. Never mix results across sessions.

## Implementation boundaries

Use Tauri 2 with React, TypeScript and Vite for the bundled UI. Organize the Rust backend as a Cargo workspace. Use Tokio, [kube-rs](https://kube.rs/getting-started/) and typed Kubernetes models for common resources, dynamic objects for discovered kinds.

| Module | Responsibility |
| --- | --- |
| Desktop shell | Tauri commands, scoped event channels, native file selection, Keychain adapter and window lifecycle |
| Web server | Axum HTTP routes, bundled assets, local and hosted authentication policies, session isolation and streaming |
| Portable Rust library | Resource models, status, filtering, applying snapshots and changes. Build natively for desktop and expose via wasm-bindgen for browsers |
| Core | Connection identities, session cancellation, provider and credential traits, resource view registry and safe error types |
| Google Cloud provider | OAuth, ADC, project and cluster discovery, endpoint trust and renewable credentials |
| Kubeconfig provider | Context parsing, validation and supported local credentials |
| Kubernetes client | Discovery, scoped reads, list/watch reconciliation, events and log streaming |

Register built-in providers and resource views at startup. Keep reusable crates independent of Tauri. A provider resolves a selection into an endpoint, trust material and credential source. The UI receives opaque session handles and display data. Rust owns connection secrets and validates resource, scope and session on every request. Expose purpose-specific commands and cancellable subscriptions. No arbitrary URL, filesystem, shell or HTTP proxy command. Permit only discovery, get, list, watch and Pod log reads against Kubernetes. Enforce this in Rust even with cluster-admin credentials.

Persist only preferences and connection references in app-local storage. Keep credentials, cluster objects, logs and OAuth callbacks out of diagnostics and frontend storage. Bundle UI assets locally, restrict webview permissions and render server text safely. Distinguish invalid credentials, insufficient scopes, disabled APIs, IAM or Kubernetes denial, network failures and TLS errors when evidence permits. Keep unaffected views usable.

## Builds and verification

Target Apple Silicon first. Document Apple command-line developer tools, stable Rust, Node LTS and npm. Pin dependencies with Cargo and npm lockfiles and include the Tauri CLI as a development dependency. From a clean checkout the intended commands are `npm ci`, `npm run tauri dev` for development and `npm run tauri build -- --bundles app` for a [local app bundle](https://v2.tauri.app/distribute/macos-application-bundle/). Document the resulting bundle path. Public distribution, notarization, a universal binary and automatic updates are outside this release.

For the browser, document the Rust WASM target, a pinned WASM build tool and an independent `npm run build:web` producing `dist/web`. Package the assets in `kubecmdr-server` with `cargo build --release -p kubecmdr-server`. The intended entry points are `kubecmdr-server local` and `kubecmdr-server hosted`. Both must run without Node or Tauri installed. Provide a Linux OCI image, a sample configuration without secrets and an example single-replica Kubernetes Deployment and Service with HTTPS ingress guidance. No public deployment is part of this design.

| Acceptance check | Required evidence |
| --- | --- |
| Local launch | Open the release bundle from Finder with no development server and no Kubernetes or Google CLI tools on PATH. The connection screen works without credentials. |
| Browser build | Build the web assets independently of Tauri. Serve the production bundle, verify the Rust WASM module loads in Safari and Chrome, and exercise GKE connection, namespace switching, live Pod updates, YAML and logs. Verify browser assets contain no credentials. |
| Local browser | Verify loopback-only binding, denial of missing or reused launch credentials and cross-origin requests, all three connection methods and stream cleanup on shutdown. Open two links, disconnect one tab independently, then verify Forget account clears both tabs for that account. |
| Hosted browser | Run the image behind a test HTTPS proxy. Verify sign-in, allowlists, independent tabs and streamed results. Two users cannot reuse each other's handles. Reject local credentials and unauthorized destinations. Test logout, expiry and restart during streaming. |
| Shared behavior | Run the same resource fixtures through native Rust and WASM and compare status, filtering, ordering and watch updates. |
| Both GCP paths | Independently sign in via browser and local user ADC, discover a project and cluster and list Pods on a reachable test GKE cluster. Exercise renewal and account switching. Record any unavailable live checks separately from mock results. |
| Account isolation | Replace a synthetic ADC file with another account's credentials. Reopening the original connection must stop before any GKE request. Repeat with an unavailable identity endpoint. |
| Local contexts | A certificate or token fixture connects. A fixture with an exec command fails without running it. The original file remains unchanged. |
| Resource browsing | Test a namespaced workload, cluster-scoped Node, custom resource, YAML, events and multi-container logs. No Secret request is issued. |
| Live correctness | Simulate updates, deletion, interrupted watches, expired versions and a delayed response after switching clusters. Verify recovery, cancellation and isolation. |
| Access boundaries | Mock API traces show only allowed Kubernetes reads. Test missing permissions, invalid CA, expired credentials and unavailable private routes. Check logs, app storage and IPC for credential leakage. |

Run Rust unit and mock HTTP integration tests, frontend type checks and component tests before packaging. Use synthetic fixtures in the repository. Never require production access for tests.

## Later releases and builder discretion

Add editing, scaling, terminal access, port forwarding and Helm management as separately authorized operations through native APIs. Revisit OAuth scopes, authorization, confirmation and auditing before enabling writes. Later define a versioned plugin SDK and isolation model around proven provider and view boundaries. No runtime plugin loader or mandatory desktop daemon in the first release.

The builder may choose individual support libraries, crate names, UI styling, test tooling and retry limits within these requirements. Changing the native API rule, supported authentication paths or read-only boundary requires a design decision.
