# How kubecmdr reads a cluster

React uses one [Host interface](src/host.ts). A command returns a reply, a subscription yields frames and evaluation projects objects into table rows. The model runs close to the UI. Kubernetes access stays in Rust on the host.

```mermaid
flowchart TD
  React --> Host
  Host --> Desktop[Tauri commands]
  Host --> Web[Browser adapter]
  Desktop --> Engine
  Web --> Server[Rust server]
  Server --> Engine
  Web --> WASM
  WASM --> Model
  Desktop --> Model
  Engine --> Core[Protocol and sessions]
  Engine --> Cluster
  Engine --> Local[Local profiles]
  Local --> Google
  Server --> Google
  Cluster --> K8s[Kubernetes API]
  Google --> APIs[Google APIs]
```

## Sessions and trust

[Core](crates/core/src) defines the wire protocol, registry and session types. The [engine](crates/engine/src) resolves a connection against its session owner before accessing a cluster. The [local host](crates/local/src/host.rs) handles trusted kubeconfig, ADC and desktop OAuth sources with separate desktop and loopback profiles. The OS keychain protects local Google refresh tokens. On macOS and Windows, the [OIDC provider](crates/local/src/oidc/session.rs) shares renewal by file and user while keeping browser login attempts separate for each session. [Credential storage](docs/guides/oidc.md#decide-whether-to-share-tokens) defaults to private records. The [native adapter](crates/local/src/oidc/private.rs) keeps existing macOS Keychain records intact. Windows stores a key per record in Credential Manager and authenticated ciphertext in the profile directory, bound to the profile and record ID. Both hosts share the YAML editor and lock by file across profiles before replacing an eligible kubeconfig. An identity change cancels the affected connections. The host checks a snapshot of the displayed settings before launching browser sign-in. The [Google client](crates/google/src) handles OAuth, GKE discovery and Monitoring calls.

The [server](crates/server/src) embeds the browser build. A local launch link grants access to the profile. Hosted mode uses individual Google sessions and operator allowlists for GKE. Keep session headers, launch URLs, source files and tokens out of logs. The browser holds session credentials in memory. It never needs a kubeconfig to render rows.

## Follow one Secret reveal

1. [SecretDetails](src/SecretDetails.tsx) calls [request](src/transport.ts) with `revealSecret`, the selected object, resource version and key. It expects a `secretValue` reply.
2. [Desktop](src/desktop.ts) invokes `call` through [Tauri](src-tauri/src/commands.rs). [Web](src/web.ts) posts to `/api/v1/call` through [server routes](crates/server/src/routes.rs). Both reach [Engine::call](crates/engine/src/commands.rs).
3. [Cluster::reveal_secret](crates/cluster/src/secrets.rs) uses a fresh authorized GET and verifies kind, namespace, name, UID and version. Only the requested key returns, as UTF-8 or labeled base64. A stale selection needs a refresh.
4. The panel shows one key for up to 30 seconds from the request. Blur, a hidden document, session abort or changed selection or version invalidates the disclosure. Clipboard copies can outlive it. Core Secrets have no YAML, editing or Events tabs.

## Follow a watch

[useRows](src/useRows.ts) requests a view or namespaces via `payloads`. [Engine::subscribe](crates/engine/src/streams.rs) routes these to [watch or watch_namespaces](crates/cluster/src/watch.rs) with cancellation. The initial list provides a snapshot before changes. Kubernetes requires list and watch separately. Without watch access the user can refresh manually. List and watch can return complete Secrets to Rust. The host builds summaries with selected metadata, type and sorted key names, excluding values and annotations before streaming.

Desktop advances a Tauri channel on demand and cancels in cleanup. In the browser, [stream.ts](src/stream.ts) decodes newline-delimited JSON from `/api/v1/subscribe`, skips heartbeats and checks generation, subscription ID, sequence and initial snapshot. Interrupted resource streams mark data stale and retry up to five times with backoff. Session expiry ends access. Effect cleanup aborts the old view.

The shared consumer drops stale frames. It serializes changes through `Host.evaluate` using the native [model](crates/model/src) or its [WASM wrapper](crates/wasm/src/lib.rs). [Configuration](crates/model/src/configuration.rs) builds kind-specific cells for discovered resources such as quotas, autoscalers and Secrets. Missing values and measured zero have different meanings. See [Configuration examples](README.md#configuration).

## Follow a Routes snapshot

[useRoutes](src/useRoutes.ts) requests one snapshot on entry, namespace changes and manual refresh. The [cluster reader](crates/cluster/src/routes.rs) lists discovered routing resources and looks up referenced Gateways. The [route model](crates/model/src/routes.rs) projects matches and hides header values. [Parent evidence](crates/model/src/routes/evidence.rs) keeps controller decisions separate from listener hostname intersections.

[Route rows](src/routeRows.ts) expand rules by match and declared hostname, retaining all parents on the same matcher. [Routes](src/Routes.tsx) filters locally before grouping by hostname and paginating. A partial snapshot keeps readable rules visible. See the [Routes guide](docs/guides/routes.md) for status meanings and scope limits.

## Operations beyond ordinary reads

- [YAML review](docs/guides/yaml-editing.md) uses `get` and `patch` on an eligible existing resource. The browser posts review separately to `/api/v1/yaml/review`. Built-in and verified local APIs use Kubernetes dry runs. Only HTTP 403 on the exact APIService GET for an eligible namespaced resource enables a local diff without PATCH. Routing is then unknown and the server may reject or modify the live patch. A denied object read or failed dry run never triggers fallback.
- The [YAML edit timestamp](docs/guides/yaml-editing.md#latest-yaml-edit-time) comes from the selected object GET response's `Date` header. The cluster layer separates user changes from the generated `kubecmdr.io/last-edited-at` annotation. Dry runs send the timestamp from the review read. Apply uses the fresh read time in the same guarded patch. Missing or invalid dates block writes. Preview checks and result comparisons verify the exact timestamp sent for that request.
- The engine binds the review mode to a single-use ID valid for five minutes. Local reviews require `confirmLocal: true`. Apply rechecks routing and the live object. A new mode, a new resource version during local review or a change to the locally reviewed user operations requires fresh review. Each confirmation permits at most one live PATCH guarded by UID and resourceVersion tests. Check the returned YAML for adjustments and reread the object after an uncertain outcome. The host never retries an uncertain write.
- [Pod shells](README.md#pod-shells) bind a TTY to the local owner and connection. Rust checks the Pod UID and container ID before and after the exec upgrade and withholds interactive input until both checks pass. Kubernetes exec has no atomic UID precondition. The fixed startup command may run during a replacement race. Shell streams never retry, and hosted requests are rejected independently of the UI.

- [Pod Files](README.md#pod-files) requires per-connection consent and exec rights. Even fixed utilities run container code. Cancellation stops waiting and cannot guarantee remote termination. Hosted operators must enable editing and Files separately.

## Volume browsing

[Browse Files](README.md#browse-persistent-volumes) gives a separate window access to one verified helper. The [engine](crates/engine/src/volume.rs) scopes an inspection offer to its connection and session, checks local consent or hosted policy and issues a single-use ticket. The child attaches with that ticket. A blocked window does not start a Job.

The [supervisor](crates/cluster/src/volume/session.rs) validates storage, consumer placement and scheduling policy, watches for changes and verifies the admitted Job and its Pod before allowing fixed file operations. A lost watch revokes access. Cleanup checks resource identities before deletion. A deadline, heartbeat watchdog and Job TTL limit abandoned sessions.

[Released volume recovery](crates/cluster/src/volume/session/retained.rs) is local only. It creates a PVC for an explicitly selected retained disk, then tests the PV identity, version, phase, policy and old claim reference in the same patch that saves the original claim details and sets the new reference. The saved annotations are for display. Authorization and cleanup use current Kubernetes objects. The PVC has no cascading Job owner because deleting it under a changed reclaim policy could destroy storage. See [cleanup verification](docs/guides/acceptance.md#verify-volume-cleanup).
