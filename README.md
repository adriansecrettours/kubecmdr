# kubecmdr

<img align="right" src="src-tauri/icons/icon.png" alt="kubecmdr wheel and terminal prompt" width="96" height="96">

Copyright © 2026 Dadasco sp. z o.o. · [Business Source License 1.1](LICENSE)

kubecmdr is a Kubernetes explorer. Inspect workloads, events, YAML, Pod logs and metrics in the Mac or Windows app, a local browser or a privately hosted browser session. Review and apply YAML edits to an existing resource using your Kubernetes permissions. [Pod Files](#pod-files) uses Kubernetes exec. [Browse Files](#browse-persistent-volumes) mounts persistent storage read-only in a temporary Job. The Rust host calls Kubernetes and Google APIs directly. You can connect without installing `kubectl` or `gcloud`.

**Windows x64.** Check [Releases](https://github.com/dadasco/kubecmdr/releases) for signed downloads. The v0.3.0 build stopped before signing and has no Windows downloads. [Verify the publisher and checksum](docs/guides/windows.md#verify-a-signed-release) before running the installer or portable app. macOS downloads remain on hold. The [v0.1.0](https://github.com/dadasco/kubecmdr/releases/tag/v0.1.0) and [v0.2.0](https://github.com/dadasco/kubecmdr/releases/tag/v0.2.0) release pages retain third-party notices and source materials for earlier recipients.

| Mode | Where credentials stay | Start here |
| --- | --- | --- |
| Mac app | Native app on Apple Silicon | [Build locally](#build-the-mac-app) |
| Windows x64 app | Native app on Windows | [Build locally](docs/guides/windows.md#build-and-verification) · [Verify the self-signed v0.2.0 files](docs/guides/windows.md#verify-v020) |
| Local browser | Loopback server on Mac or Windows x64 | [Open a private launch link](docs/guides/local-web.md) |
| Hosted browser | Linux server with individual Google sessions for GKE | [Configure private HTTPS access](docs/guides/hosted.md) |

For GKE, [connect with Google Sign-In or Application Default Credentials (ADC)](docs/guides/google.md) to load the last hour of [cluster and Pod metrics](#graph-sources). See the [v0.2.0 verification results](docs/guides/acceptance.md#v020-desktop-release) for tested environments and remaining live checks.

On Windows, see [Google Sign-In for the installer and portable app](docs/guides/google.md#google-sign-in-on-windows) if **Sign in with Google** is disabled or you see **No built-in client in this build**.

## Pod shells

In the Mac or Windows app or a local browser, select a Pod, open **Containers** and choose **Start Pod Shell** beside a running container. Check the cluster, namespace, Pod and container above the prompt before typing. Commands run in that container and can change its files and processes.

The container needs `/bin/sh`. kubecmdr launches interactive Bash when available on PATH and falls back to sh. The [Pod Files exec permissions](#pod-files) also apply to shells. Shell access is independent of the Files toggle and unavailable in hosted sessions.

Each launch opens a tab. Drag the divider or focus it and use the arrow keys to resize. Use **Tab** for shell completion and **Shift+Tab** to move focus back to the dock. The terminal uses the same 11px font as Logs. You can collapse the dock or change namespaces without ending a shell. A [local browser page](docs/guides/local-web.md#pod-shells) allows two connecting or active shells.

Use `exit` to end the shell. Its output stays visible until you close the tab. Closing the tab, switching clusters, disconnecting or reloading closes the connection. A remote process may continue after disconnection. To reconnect, start a new shell.

## Forward a TCP port

In the Mac app or local browser, click a grey TCP port in **Pods** or **Services**. Check the destination, then leave the local port blank for automatic assignment or enter a port from 1 to 65535. Choose **Start forwarding**. HTTP and HTTPS enable browser actions. Automatic opening is optional.

A green port shows the assigned local port. Click it again or open **Network → Port Forwards** to copy the address, open a web port or stop forwarding. The list covers all namespaces on this connection. Switching clusters or disconnecting stops the forwards.

**Other processes on this machine can use the listener** at `127.0.0.1`. Forward only trusted applications and stop when finished. See [permissions, Pod selection and session lifetime](docs/guides/local-web.md#port-forwarding). Hosted browser and Windows desktop sessions do not offer forwarding.

## License

Open **kubecmdr → About kubecmdr** on Mac or click the kubecmdr icon in the browser to read the full terms. The Mac window opens at 800 × 700. Resize the window or scroll through the license and third-party notices.

The [license](LICENSE) permits non-production use and includes a personal-use grant and a 14-day evaluation for organizations. Other production use requires a commercial license from Dadasco sp. z o.o. The change license is AGPL v3 or later, effective December 10, 2029 or the fourth anniversary of the version’s first public distribution, whichever comes first.

## Build the Mac app

Use macOS 13 or later with Apple Command Line Tools, stable Rust and Cargo, Node.js LTS and npm. For a local app, run `npm ci` and `npm run tauri build -- --bundles app` from the repository root. You can [import your own Google client](docs/guides/google.md#configure-a-desktop-client) in the app.

For a local DMG with your own Desktop OAuth client, run the following commands. Keep the installer private while the [Mac distribution review](docs/open-source-policy.md) is open.

```sh
npm ci
KUBECMDR_DESKTOP_OAUTH_JSON="$(cat /path/to/desktop-client.json)" npm run build:dmg
```

Find the installer and checksum in `target/release/bundle/dmg/`. The app bundle is in `target/release/bundle/macos/kubecmdr.app`. The app embeds the desktop UI and runs independently of the web server, WASM, Node, kubectl and gcloud.

## Connect

On **Connections**, choose a saved cluster or a connection method under **Add cluster**. To use **Kubeconfig**, pick a trusted file or select a context from `~/.kube/config`. Use verified HTTPS. Current macOS and Windows x64 source builds support [OIDC kubeconfigs](docs/guides/oidc.md#check-an-existing-kubeconfig), static bearer tokens and client certificates in both the desktop app and local web server. OIDC can renew access automatically with a usable refresh token. If the app asks for a static token or certificate, [check the credential message](docs/guides/oidc.md#troubleshoot-a-credential-message). Refreshed tokens stay in [private storage](docs/guides/oidc.md#decide-whether-to-share-tokens) unless you enable sharing for an eligible file under `~/.kube/`. Executable credential plugins are unsupported.

For GKE in a configured Mac build, select **Google Sign-In → Sign in with Google** and choose your account in the default browser. You can also use a local authorized-user ADC file. Follow the [Google setup guide](docs/guides/google.md). Keep credential files outside this repository. Missing Google configuration leaves kubeconfig available.

## Switch and manage clusters

On the Mac, click the cluster name in the window title bar. In a browser, click it in the top bar. Choose a saved cluster or trusted kubeconfig context to switch connections.

**Save current cluster** gives this connection a display name. **Add cluster** opens the connection choices and offers to save a new entry after you connect. **Disconnect** returns to Connections.

Use **Manage clusters** to rename or remove saved entries without interrupting the current view. You can also change the saved context within the same trusted kubeconfig. Select the updated entry to switch to it. To change a GKE target or endpoint, add the new connection and remove the old entry. Removing a saved entry keeps credentials and external files intact.

The desktop app and local browser each keep a separate profile. Hosted GKE entries last only in the current tab until reload, sign-out or session expiry.

## Browse resources

### Find a resource type

Type part of a resource type in **Filter resources**. For example, `deploy` matches **Deployments**. Under **Discovered**, you can also search by API group or version. Hover over a kind to see its complete name. To find an individual object in the selected table, use **Search by name**.

Choose **Hide sidebar** to give the table more space. Click the current resource type in the toolbar to open **Find resource**. It uses the same case-insensitive matching as the sidebar and starts with an empty search each time. The sidebar keeps its own filter.

- Type a query and press Enter to select the first match.
- Use ↑ or ↓ to move through the results and Enter to select one.
- Press Escape to close the dropdown without changing the selection.

On narrow screens, **Show sidebar** opens a temporary list over the table. Choose a resource type or press Escape to close it. Opening this list leaves your desktop sidebar preference unchanged.

To browse cluster events, choose **Cluster → Events** in the sidebar or search for **Events** in **Find resource**. Both menus show one entry even when the cluster exposes two Events APIs. kubecmdr uses `events.k8s.io` when discovery lists it and falls back to core `v1` when that’s the only Events API available.

### Resize and restore panels

Drag the sidebar’s right edge or the top edge of the details panel. For keyboard control, press Tab to focus a divider, then use the arrow keys to resize it. Home and End select the minimum and maximum sizes. Double-click a divider to clear its saved size and restore the default.

| Setting | Default |
| --- | --- |
| Desktop sidebar | Expanded, 220 px wide |
| Narrow-screen sidebar | Closed, 220 px wide when open |
| Details panel height | 43% of the available height |

The app saves the desktop sidebar’s expanded or collapsed state, both sidebar widths and the details height locally. If the window is too small, the panel temporarily shrinks to fit. Switching clusters keeps your preferences.

The [local browser server](docs/guides/local-web.md#layout-preferences) saves these settings in its server profile, so they survive a restart even when the port changes. The desktop app and hosted browser each keep their own settings in local storage.

### Inspect a resource

Select a row to inspect labels and annotations in **Overview**. Expand long values with **Show value**. The **YAML** tab highlights syntax and preserves the original text for copying. Large or densely tokenized documents display as plain text.

### Deployment and StatefulSet actions

Under **Workloads**, choose **Deployments** or **StatefulSets**. Open **⋮** in the **Actions** column for the workload. Check the cluster, namespace and name before confirming. **Cancel** leaves the workload unchanged.

Each action uses the connected identity and has its own [permission check](docs/guides/hosted.md#deployment-and-statefulset-actions). An action stays disabled if its check fails or access is denied. Stale rows cannot be changed. These actions work independently of YAML editing on desktop, in the local browser and in hosted sessions.

**Before scaling down or deleting a StatefulSet**, check its [volume claim retention policy](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention). Setting `whenScaled` or `whenDeleted` to `Delete` can remove persistent volume claims for the affected Pods.

#### Restart

Choose **Restart** and confirm to update the Pod template’s `kubectl.kubernetes.io/restartedAt` annotation. Watch Pod status and the ready replica count to follow progress.

- Deployments follow their rollout strategy. Paused Deployments wait until resumed.
- StatefulSets follow their update strategy. With `OnDelete`, existing Pods keep running until manually deleted. A rolling update partition can limit which Pods restart.

#### Scale

Choose **Scale** to see the desired replica count. Enter a whole number or use **−** and **+**, then choose **Scale** to apply the change. **Zero stops all replicas** and keeps the workload so you can scale it back up later.

If the workload changes while the dialog is open, Kubernetes can reject the update. Reopen Scale to review the latest count before retrying.

#### Delete

Choose **Delete**, type the exact workload name, then choose **Delete** again. Case and whitespace must match. Kubernetes removes the workload and cleans up its managed Pods in the background. For Deployments, this also removes managed ReplicaSets.

A request acknowledgement means Kubernetes accepted the action. Check live status for completion. If the result is uncertain, check the workload and its Pods before retrying.

### Read local timestamps

Resource details, events, metrics, Lease renewals, file modification times and individual CronJob starts use your device’s local time. For example, `2026-12-13 14:35:07 CET` shows the date, 24-hour time with seconds and the zone abbreviation. The abbreviation follows daylight saving time at that instant. If your device has no short name for the zone, it shows a GMT offset.

Timestamps stay on one line in tables. Scroll horizontally to see the full row on a narrow screen. Age columns show elapsed time. Raw YAML, JSON and log text keep their original timestamps.

### Read resource status

Status badges keep the state visible in text. Green marks healthy states such as **Ready** and **Scheduled**. Amber marks states such as **Pending** and **Suspended**. Red flags failures and gray indicates an unknown or unclassified state.

For resources without a dedicated status summary, **Status** shows the condition type with the most recent `lastTransitionTime`. If timestamps tie or none are valid, the first matching condition in API order wins. When no condition has a usable type, the table shows `status.phase`.

Hover over a condition to see its reported value. Green means `True` and red means `False`, except for **Degraded**, **Failed** and **Stalled**, where the colors reverse. For example, a green **Failed** means the controller reported `Failed: False`. Gray indicates an unknown, missing or unrecognized condition value.

A dash means the resource has no status to display. If every row in the current results lacks a status, the column disappears. An explicit `Unknown` remains visible. Searching or receiving a live update can bring the column back.

### Services

Open **Network → Services** to compare addresses and ports. On Mac and local web, select an individual TCP port to [forward it locally](#forward-a-tcp-port). Select **Status** to sort by Service type. A load balancer keeps the **LoadBalancer** label while it waits for an address.

| Column | How to read it |
| --- | --- |
| Cluster IP | Lists internal addresses, including both IPv4 and IPv6 on dual-stack Services. A headless Service shows `None`. |
| External IP | Shows configured external IPs and assigned load balancer addresses or hostnames. `Pending` means the load balancer is awaiting an address. An ExternalName Service shows its DNS target. |
| Ports | `80, 443/TCP` groups two TCP ports. In `6379:30679/TCP`, the Service port is 6379 and the node port is 30679. |

A dash (—) means the field has no value. When a watch is active, assigned addresses appear automatically.

### Configuration

Choose **Configuration** to compare ConfigMaps, Secrets, resource quotas, limit ranges, horizontal and vertical Pod autoscalers, Pod disruption budgets, priority classes, runtime classes and leases. You can also inspect mutating and validating webhook configurations, admission policies and their bindings. Only resources advertised by the cluster appear. Storage classes are under **Storage** and ingress classes under **Network**.

The table shows details specific to each kind. For example, quotas pair usage with hard limits, autoscalers compare current metrics with targets, and disruption budgets show allowed disruptions. A dash means the cluster did not supply a value. Zero is a reported value.

Open **Configuration → ResourceQuotas** or **LimitRanges** to compare [live CPU and memory usage](#compare-cpu-and-memory) across namespaces. Each row includes all running pods in its namespace, even when a quota has a narrower scope. Rows in the same namespace repeat the same totals. Count each namespace once when comparing totals.

The bars mark the running pods’ combined requests and limits. **Used / hard** shows Kubernetes quota accounting, which can differ from measured usage. In **LimitRanges**, the default and maximum values describe the configured rules.

Open **Configuration → HorizontalPodAutoscalers** or **VerticalPodAutoscalers** to sort by measured **CPU** or **Memory**. Both columns sum [live usage](#compare-cpu-and-memory) across running pods for the target in the autoscaler’s namespace. For example, two pods using 100m and 150m show 250m in **CPU**. The HPA **Metrics** column compares current metrics with scaling targets. The VPA **Recommended CPU** and **Recommended memory** columns show suggested container requests.

For built-in workloads, kubecmdr reads the target selector when present and otherwise follows controller ownership, including ReplicaSets during a Deployment rollout and Jobs created by a CronJob. Custom controllers are supported when they directly own the pods. Two autoscalers targeting the same workload each show its full usage.

Open **Configuration → PodDisruptionBudgets** to compare [CPU and memory usage](#compare-cpu-and-memory) alongside disruption allowances. Select either usage heading to sort. If two budgets select the same running pod, each row includes its usage. Adding the rows can therefore double-count that pod.

#### Check ConfigMap and Secret usage

Open **Configuration → ConfigMaps** or **Configuration → Secrets** and select **CPU** or **Memory** to sort by [live usage](#compare-cpu-and-memory). Each row sums the full usage of running pods that directly reference the object in the same namespace. Secret values stay masked.

kubecmdr checks these fields in each pod spec.

- **Environment** — `env[].valueFrom` and `envFrom` in regular, init and ephemeral containers.
- **Volumes** — ConfigMap and Secret volumes, projected sources and Secret references in inline storage volumes.
- **Image pulls** — `imagePullSecrets` on the pod.

A name in a literal environment value or annotation does not count. A pod using 150m of CPU that mounts a ConfigMap and also reads it through an environment variable contributes 150m to that row. If it references a Secret too, the Secret row includes the same 150m. Adding the rows can double-count the pod.

**If a reading shows a dash**, check the running pods in that namespace for a direct reference. If there are matches, check their readings in **Workloads → Pods**. A missing or stale sample can leave the total unavailable. For example, if one matching pod lacks a CPU reading, the CPU column shows a dash while a complete memory total can still appear. A measured zero stays visible.

#### Inspect a Secret

1. Select **Configuration → Secrets** and check the namespace. The list shows each Secret’s type and key count.
2. Open a row and verify the namespace and name. Choose **Reveal** beside one key. Each reveal fetches the current object and checks its identity and version. If the Secret changed, refresh and select it again.
3. Choose **Copy** to copy the displayed value, or **Hide** to mask it. Binary values that cannot be decoded as UTF-8 appear as labeled base64. Only one key is visible at a time.

The 30-second timer starts when you choose **Reveal**. Changing selection, losing window focus or receiving a new version also hides the value. **Copied values remain on your clipboard.** Core Secrets have no YAML, editing or Events tabs.

The active Kubernetes identity needs `list` for the table, `watch` for live updates and `get` for Reveal. Kubernetes can return complete Secrets to a client with list or watch permission. The Rust host strips values and annotations before streaming summaries to the UI. Grant these permissions only to trusted identities.

### FluxCD

Open **Cluster → FluxCD** to see reconciliation health across all namespaces. Select a Kustomization or HelmRelease name for details, or expand its arrow to inspect managed resources down to individual Pods. The menu appears when kubecmdr discovers a supported Flux API.

Choose **Graph** beside a Kustomization to [trace its deployed resources](docs/guides/fluxcd.md#explore-a-kustomization-graph). Follow ownership and reference links, filter by health and open a Pod’s logs without leaving the graph.

See [Trace a FluxCD failure](docs/guides/fluxcd.md) for state definitions, refresh behavior, read permissions and missing inventory troubleshooting.

### Search YAML and Pod logs

With focus in **YAML**, **Edit YAML** or **Logs**, press **Cmd+F** on Mac or **Ctrl+F** on Windows and Linux. You can also click the search field. Type literal text and use **Aa** to match case. In the search field, press **Enter** for the next match, **Shift+Enter** for the previous one or **Escape** to clear the search. The editor searches your unsaved draft.

In **Logs**, use **Find** to see a match in context or **Filter** to show only matching lines. Switch between them without retyping your query. For example, filter for `timeout`, then switch to Find to read the lines leading up to each timeout.

**Follow** keeps receiving logs while you search. Find pauses automatic scrolling while you inspect matches. Filter follows new matching lines. Clear the query to return to the latest output while Follow is on. Search covers only the selected container’s loaded output, up to 2,000 lines or 1 MiB, whichever comes first.

### Edit resource YAML

Select an existing resource, open **YAML** and choose **Edit YAML**. **Review changes** previews the patch with Kubernetes. Check the target and proposed field changes, then select **Apply** to send the patch. Mac and local browser sessions support editing by default. Hosted deployments require operator opt-in. See the [YAML editing guide](docs/guides/yaml-editing.md) for permissions, conflicts and limits.

### Pod Files

In Pod details, open **Files** and review the warning before choosing **Enable Files**. Consent covers all accessible Pods and containers on this connection until disconnect. Reconnecting requires fresh consent. Hosted deployments also require [operator opt-in](docs/guides/hosted.md#pod-files).

**Enable only for trusted workloads.** Exec grants command execution. Even a fixed utility can run untrusted image code and reveal mounted Secrets or service account tokens. The Files view does not call the Secret API. Paths and file types can change during a read. Previews stay in memory.

The current user needs Pod read access and `get` on `pods/exec` for the WebSocket GET upgrade. Clusters enforcing [WebSocket creation authorization](https://v1-35.docs.kubernetes.io/docs/reference/command-line-tools-reference/feature-gates/#feature-gates) also require `create` on `pods/exec` (the default in Kubernetes 1.35). The API endpoint and intermediaries must support WebSocket upgrades. kubecmdr uses existing credentials and OAuth scopes and grants no permissions.

Choose a running Linux container. Files tries `stat`, `find`, `head` and `du` directly for metadata, listing, preview and usage. Images missing a capability may need `sh` and compatible tools such as BusyBox `stat` or `dd`. Shell-free images work where the direct tools suffice.

- Expand folders on demand. Counts and bytes cover visible immediate entries, with logical sizes for regular files. Listings stop at 5,000 entries or 2 MiB.
- Select a regular file to preview up to 1 MiB of UTF-8 text. One additional byte checks for truncation. Links and special files show metadata only.
- **Calculate total size** requests recursive disk usage once, including hidden entries and nested mounts, without following symlinks. **Cancel** stops waiting. Browsing times out after 10 seconds and disk usage after 30 seconds. Closing the transport cannot guarantee the remote process stops.

### Browse persistent volumes

The PersistentVolumes table shows **Claim namespace** and **Claim name** from `spec.claimRef`. After temporary browsing, released PVs show their saved original claim when the temporary UID matches. Choose **Browse Files** from a PersistentVolume or PersistentVolumeClaim row. Check the cluster, namespace, binding, consumers and image before confirming. Desktop and local web require you to attest to the [trust and admission controls](#volume-browser-requirements) below. [Hosted web](docs/guides/hosted.md#volume-browser) requires operator opt-in. Allow pop-ups and keep the parent open. Cancelling confirmation or blocking the pop-up creates no Job.

**The entire claim is visible**, even outside application subpaths. Only browse trusted storage with trusted writers. A writer can change a file between checks and reads. Reads compete for I/O and provide no snapshot. kubecmdr creates one temporary Job in the claim namespace. For bound volumes it leaves the application and binding alone and runs fixed commands only in the verified helper. This consent grants no terminal, Pod Files or YAML editing access.

- Use a Bound filesystem claim and matching Bound PV, or follow the [released volume workflow](#browse-a-released-volume). Block volumes and hostPath are excluded. ReadWriteMany and ReadOnlyMany need driver support for a concurrent mount. ReadWriteOncePod requires an unused claim.
- With active ReadWriteOnce consumers, all must be running on the same known, ready, schedulable node. The scheduler must place the helper there. An unused claim can schedule normally. A new consumer, replacement, termination or loss of safe placement ends exclusive browsing. Binding changes or lost monitoring also end access. **A mount can delay application relocation or failover**, especially during outages. Never force detach.
- Open folders on demand and refresh to see changes. Each listing stops at 5,000 entries or 2 MiB. Two reads can run at once. The 10-second timeout can arrive first on large or slow directories. Preview up to 1 MiB per regular file. Links and special files show metadata only. Files inaccessible to UID/GID 65532 stay inaccessible. No recursive usage scans, downloads, uploads, edits or execution of file content.
- Startup times out after 90 seconds while connected. The Job deadline starts at 30 minutes. **Extend** adds 30 minutes after safety and permission checks. A denied patch leaves the deadline unchanged. Choose **Cancel** while starting or **End session** when ready. Closing or disconnecting also stops renewals and requests cleanup.
- Local and hosted web windows acknowledge the session every five seconds. The server starts cleanup after 20 seconds without an acknowledgement, even if the status connection appears open. A suspended or heavily throttled browser can lose its session. Reopen **Browse Files** to start again.
- Volume watches request a 24-hour timeout. Losing any required watch ends the session even if the Job deadline was extended. The API server or a proxy may close watches earlier.
- The backend renews every 10 seconds. On deletion the helper exits on SIGTERM with a five-second Pod grace period. A running helper exits after 45 seconds without renewal. **Loss before startup can leave a pending Job until its deadline.** Finished Jobs become eligible for TTL cleanup after 60 seconds. Actual removal and mount release can lag. For pending cleanup, [verify the exact Job and Pod](docs/guides/acceptance.md#verify-volume-cleanup).

#### Browse a released volume

On desktop or local web, select **Browse Files** on a **Released** filesystem PV with reclaim policy **Retain**. If the former namespace exists, the old claim name must be unused and no Pod may still reference it. If it was deleted, select an existing trusted namespace and choose **Check namespace**. The dropdown preselects `default` when available. If you cannot list namespaces, enter the name manually. Review the proposed temporary PVC and explicitly approve replacing the old claim reference. The browser checks the PV again, creates a matching PVC in the confirmed namespace and replaces the stale reference directly with the new claim identity. BusyBox starts only after both sides report Bound.

Only proceed in a trusted namespace. Other users able to create Pods there could mount the temporary claim. **Keep the policy at Retain throughout the session and cleanup.** Kubernetes cannot atomically check PV policy and delete a PVC. On close, kubecmdr removes the helper first, then checks the PV and unused claim before deleting the temporary PVC. The PV normally returns to Released with the deleted temporary claim's reference. The original reference is permanently replaced.

Before mounting, kubecmdr saves the original PVC name and namespace in `kubecmdr.io/original-claim-name` and `kubecmdr.io/original-claim-namespace` on the PV in the same patch as the binding change. The temporary claim and Job use a shortened name with a unique `-kubecmdr-…` suffix. The `kubecmdr.io/temporary-claim-uid` annotation ties the saved values to that binding. Repeated browsing keeps the original values. An older anonymous helper reference alone cannot identify the original claim.

A crash or failed safety check can leave a PVC behind. Job TTL does not clean up claims. [Verify cleanup](docs/guides/acceptance.md#verify-volume-cleanup) before reusing storage.

#### Troubleshoot volume startup

- **Missing PriorityClass**. Follow the [setup instructions](#volume-browser-requirements). End any earlier session before creating the class, since a pending Job can start when the class appears.
- **Missing namespace**. For a released PV, check who can create Pods in the selected namespace before accepting the preselection. A terminating namespace cannot host the temporary PVC.
- **AttachVolume failed**. Inspect the helper Pod’s events. If the storage provider reports a missing disk, check its identifier, project and zone against the PV. A retained PV can outlive its disk. Rebinding cannot recover deleted files. Ask the storage operator to verify backups and restore to a separate disk if needed.
- **Cleanup pending**. [Check the Job, Pod and temporary claim](docs/guides/acceptance.md#verify-volume-cleanup). Keep the reclaim policy at Retain and leave unfamiliar objects alone.

#### Volume browser requirements

The connected identity needs API discovery, access to list the resources being browsed and `create` on `selfsubjectaccessreviews.authorization.k8s.io`. The browser checks the following additional rights. Enable WebSocket upgrades to Kubernetes.

| Scope | Resource | Verbs |
| --- | --- | --- |
| Cluster | persistentvolumes | get, watch |
| Cluster | priorityclasses.scheduling.k8s.io | get on `kubecmdr-volume-browser`. Optional create for local setup only. |
| Cluster, active ReadWriteOnce only | nodes | get, watch |
| Claim namespace | persistentvolumeclaims | get, watch |
| Claim namespace | pods | get, list, watch |
| Claim namespace | pods/exec | get, create |
| Claim namespace | jobs.batch | create, get, watch, delete. Add patch for extension only. |

For released volumes, you also need `patch` on the selected PV plus `get` on the former and target namespaces and both `create` and `delete` on PVCs in the target namespace. Restrict PV patch rights to trusted operators.

Job creation and exec rights can allow arbitrary code outside kubecmdr. Limit them to trusted identities and namespaces. **Operators must enforce the helper template at admission** on Jobs and Pods, including updates. kubecmdr checks the admitted Job and owned Pod before exec. These checks cannot undo admission changes or make a Pod name lookup and exec atomic. It installs no policy.

Require a single Linux worker with the approved digest and command, `terminationGracePeriodSeconds: 5`, no retries (`restartPolicy: Never`, `backoffLimit: 0`), `podReplacementPolicy: Failed`, no preemption, no host access, token, injected credentials, extra containers or mounts. Require UID/GID 65532, no fsGroup, no privilege escalation, all capabilities dropped, RuntimeDefault seccomp and a read-only root filesystem. Only allow the intended claim at `/volume` with both PVC source and mount `readOnly: true`, plus a 1 MiB memory emptyDir at `/run/browser` for heartbeats. The runtime must support `recursiveReadOnly: Enabled` and report it in Pod status. Require Job deadline and TTL controllers. Check quota for requests of 10m CPU and 16 MiB memory and limits of 100m and 64 MiB.

The browser checks the following PriorityClass before offering a session and again before Job creation. If it is missing, desktop and local web users with permission to create PriorityClasses can review the cluster, confirm the settings and choose **Create PriorityClass**. This persistent, cluster-wide change is separate from opening the browser. Existing classes are never modified. Before creating the class, check for pending helper Jobs from earlier sessions. Kubernetes may retry them once the class exists. For hosted use or restricted accounts, ask a cluster operator to provision it once.

```yaml
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: kubecmdr-volume-browser
value: -1
globalDefault: false
preemptionPolicy: Never
```

The default Linux amd64/arm64 image is `docker.io/library/busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662`. Use a trusted mirror that preserves the digest or verify a replacement with compatible `/bin/busybox` applets including sh, sleep, rm, touch, stat, find and head. Only `repository@sha256:<64 hex digits>` is accepted. For example, with the Mac app closed, merge this setting into `~/Library/Application Support/kubecmdr/app.kubecmdr.desktop/profile.json`, preserving other entries.

```json
{
  "volumeHelperImage": "registry.example.org/library/busybox@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662"
}
```

See [local web settings](docs/guides/local-web.md#volume-browser) or [hosted settings](docs/guides/hosted.md#volume-browser) for server overrides.

### CronJob calendar

Open **Workloads → CronJobs → Calendar** to compare planned starts across a week in your local time zone. The calendar keeps your namespace, name and status filters. Select any hour to see job names, namespaces and start times.

**Green means no additional starts.** Jobs that repeat regularly every 15 minutes or more often appear above the grid and count toward the hourly total. For a window from 04:45 to 05:15, [check both hours](docs/guides/cronjob-calendar.md#check-a-window-that-crosses-an-hour) and confirm whether earlier jobs are still running.

### Compare CPU and memory

Select **CPU** or **Memory** to sort by measured usage. A dash means no reading is available. A measured zero stays visible. Nodes use cores and GiB with the same [allocatable capacity scale as Info](#read-node-cpu-and-memory-bars). Pod values use millicores and MiB. Pod bars compare each value with the largest visible value in that column.

Other tables combine pod samples. The green bar shows usage. Purple and orange ticks mark requests and limits, respectively. The full bar represents the combined limit when available. Otherwise it represents the larger of the row’s requests and the highest visible usage. Hover over a reading to check its scale.

| Table | Pods included |
| --- | --- |
| Deployments, StatefulSets, DaemonSets, ReplicaSets | Owned pods with running containers, including ReplicaSets across a Deployment rollout |
| Jobs and CronJobs | Active pods owned by the Job or its parent CronJob |
| [ConfigMaps and Secrets](#check-configmap-and-secret-usage) | Running pods with a direct reference to the object in their pod spec |
| Namespaces, ResourceQuotas and LimitRanges | All running pods in the namespace, including standalone pods |
| [HorizontalPodAutoscalers and VerticalPodAutoscalers](#configuration) | Running pods of the referenced workload in the same namespace |
| PodDisruptionBudgets (policy/v1) | Running pods matching the budget’s selector in its namespace. An empty selector (`{}`) matches all pods there. An omitted selector matches none. |
| Services and NetworkPolicies | Running pods matching the selector in the same namespace. An empty policy selector selects all pods there. A Service without a selector contributes none. |
| [Routes](docs/guides/routes.md), Ingresses, HTTPRoutes, GRPCRoutes, Gateways, GatewayClasses and IngressClasses | Running pods selected by backend Services, counted once per row |

These totals require access to Pod objects and Pod metrics as well as the resources linking a row to its pods. Missing samples can leave a total unavailable. Resources you cannot list can limit coverage.

### Nodes

Open **Cluster → Nodes** to compare each node’s first internal IP address, kubelet version, scheduling state, conditions and age. Select a column heading to sort, or select a node name for details. A dash means the value is unavailable.

**Schedulable** shows **No** for a cordoned node. **Yes** means the node is uncordoned. Taints, resource limits and Pod placement rules can still prevent scheduling.

**Conditions** shows **Ready**, **NotReady** or **Unknown** alongside active conditions such as **DiskPressure**. During deletion, **Terminating** appears alongside readiness. For CPU and memory usage, open **Cluster → Info**.

### Find a route

[Trace a request to its destination](docs/guides/routes.md) and troubleshoot missing paths or incomplete controller reports.

Open **Network → Routes** when Ingress, HTTPRoute or GRPCRoute is available. The **URL** column shows each declared hostname once. **Matchers** lists its paths or RPCs, match types and destinations. For example, `GET /orders` and `POST /orders` appear together under `api.example.com`. A matcher attached to multiple gateways appears once.

Select a matcher or focus it and press Enter to inspect its source, namespace, gateway or Ingress class, parent statuses, listeners, conditions, filters and weighted destinations. **Open source** opens the declaring resource. Header values are hidden in the inventory.

Search by hostname, method, HTTP path, RPC, backend, source, namespace or gateway. Search treats patterns literally and filters matchers across the entire loaded inventory. The namespace picker filters the resource declaring the rule. **Show more** adds another 250 hostnames with their matchers. **Refresh** reloads the snapshot.

Parent status reflects controller reports for the route attachment. Accepted does not guarantee a response. Ingress acceptance stays Unknown. kubecmdr sends no requests to application URLs. It uses Kubernetes list permissions on the visible routing resources and may need get on referenced Gateways in other namespaces. A partial inventory preserves readable results and flags missing evidence. Narrow the namespace selection if you reach the 64,000 match limit.

### Cluster metrics

Open **Cluster → Info** to check workload health, node readiness, CPU usage in cores and memory in GiB. Workloads and node metrics refresh independently every 30 seconds. Use **Refresh** for an immediate update. Sample times appear in your local time zone.

#### Find workloads by status

**Workloads** shows one ring each for Pods, Deployments, DaemonSets, StatefulSets, ReplicaSets, Jobs and CronJobs across all namespaces. The center shows the total number of objects. An empty ring means zero objects. **Unavailable** means the app could not get a complete list.

Select a ring segment or its status button to open the matching resource list. For example, choose **Failed** under Pods to inspect failed Pods. Use Tab and Enter to select a small segment through its button. The list opens across all namespaces with an empty name search. You can narrow it by namespace or name, sort, refresh and inspect details while the status filter stays active. Use the × on the filter to clear it.

The table follows live changes, so its count can differ from the last snapshot. A category can group several detailed statuses. For example, **Error** includes Pods in a crash loop or waiting after an image pull failure. **Not ready** includes running Pods with unready containers.

#### Read node CPU and memory bars

The full width of each bar represents the node's allocatable capacity. Green shows measured usage. The purple **Req** marker shows the sum of requests and the orange **Lim** marker shows configured limits for Pods assigned to that node. Completed and failed Pods are excluded.

On a node with 8 allocatable cores, **Lim 10 (125%)** means the combined CPU limits exceed capacity. The marker stops at the right edge. **Partial** means the sum covers only configured limits, with a count of Pods missing some or all limits. **No limit** means no limit was configured for that resource. A dash means the value is unavailable.

In **Live**, usage totals exclude samples older than two minutes or without a valid timestamp. Usage percentages divide total usage by total allocatable capacity and appear only when all nodes have data.

On GKE, [Metrics Server](https://docs.cloud.google.com/architecture/best-practices-for-running-cost-effective-kubernetes-applications-on-gke) collects data from kubelets and exposes it through the [Kubernetes Metrics API](https://kubernetes.io/docs/tasks/debug/debug-cluster/resource-metrics-pipeline/). CPU is the average number of cores used over the sampling window. Memory is the working set at sample time, shown in GiB. Info uses your existing cluster credentials.

#### Kubernetes read permissions

Info uses cluster-wide `list` access for each data source independently.

| API group | Resources | What they provide |
| --- | --- | --- |
| Core (`""`) | `nodes` | Readiness and allocatable capacity |
| `metrics.k8s.io` | `nodes` | Live CPU and memory usage |
| Core (`""`) | `pods` | Pod statuses and per-node requests and limits |
| `apps` | `deployments`, `daemonsets`, `statefulsets`, `replicasets` | Controller readiness |
| `batch` | `jobs`, `cronjobs` | Job and schedule statuses |

If access to one kind is denied, the other charts remain available. Without cluster-wide Pod access, Info can still show node usage, but requests and limits are unavailable.

If the Metrics API becomes available after you connect or API discovery failed temporarily, reconnect to the cluster to run discovery again.

### Pod list

**Containers** shows each app container in declaration order, followed by separate groups for init and ephemeral containers. Hover over an icon or focus it with the keyboard for the container name, role, state, reason and restart count.

| Indicator | State |
| --- | --- |
| Green check | Ready |
| Amber circle | Running, not ready |
| Amber clock | Waiting |
| Red cross | Failed or backing off |
| Purple double check | Completed successfully |
| Gray question mark | Status unknown |

**Ports** lists unique declared container ports and protocols. Select a TCP button to [forward a port](#forward-a-tcp-port) on Mac or local web. **Controlled by** shows the immediate controller, so a Deployment-managed Pod typically shows its ReplicaSet.

**CPU** and **Memory** show live usage in millicores and MiB. The list reads the Metrics API every 15 seconds and requires `list` on `pods` in the `metrics.k8s.io` API group. All namespaces uses one cluster-wide list. Selecting specific namespaces issues a list per namespace, with additional requests for pagination. Missing, stale or incomplete measurements appear as `—`. A zero is a measured value. Sort by usage to find the busiest Pods first or last. Missing values stay at the bottom.

### Pod details

Select a Pod to open the inspector below the list. Drag the divider or focus it and use the arrow keys to resize. **Expand** fills the explorer and **Restore** returns to the previous split. Press Escape to close the panel.

The header follows the Pod list. The configuration, container states and YAML come from a timestamped snapshot. Choose **Refresh Pod** to read them again. If a refresh fails, the panel labels the previous snapshot as stale. Events, metrics and logs load when you open their tabs.

#### Investigate a restart

1. In **Overview**, check the conditions and failure summary. Choose **Inspect** beside a container to see its current and previous states. If scheduling failed, open **Events** for the scheduler's message.
2. In **Containers**, compare the last exit reason, code and time with requests, limits and health probes. For example, if the reason is `OOMKilled`, check the memory limit and open **View metrics**. The highlighted row shows the selected container when available. The Pod graph can include other containers.
3. Choose **Previous logs** for the most recently terminated instance. This requests up to 200 lines once and requires access to `pods/log`. If Kubernetes no longer has those logs, the panel reports the error. Select **Current** to return to the running instance and use **Follow**.

#### Read long log lines

Open **Logs** and turn off **Wrap lines** beside **Follow** to keep each line on one row. Scroll horizontally inside the log pane to read the rest. You can switch wrapping on or off while following logs without clearing the output or stopping the stream.

Wrapping starts on. The setting applies to current and previous logs across Pods and containers. The app or browser remembers it locally for the same site and port. If local storage is blocked, the setting lasts until you close the log view.

#### Inspect configuration

| Tab | What to check |
| --- | --- |
| Overview | Owners, node, IPs, service account, QoS, conditions, labels and annotations |
| Containers | Application, init and ephemeral containers, image IDs, commands, environment sources, probes, resource settings and security context |
| Networking | Pod and host addresses, DNS, host aliases, ports and protocols |
| Storage | Volume sources, claim names, mount paths and devices by container |
| Scheduling | Priority, selectors, affinity, tolerations, scheduling gates and topology spread |
| Events | Related events for this Pod UID, newest first |
| Metrics | [CPU and memory readings and history](#pod-metrics-and-graphs) |
| Logs | Current or previous output for one container |
| Files | [Browse files](#pod-files) after separately enabling access |
| YAML | Copy the manifest or [review and apply changes](docs/guides/yaml-editing.md) when editing is enabled |

Literal environment values are hidden until you reveal them individually. Refresh hides them again. The inspector shows Secret references without retrieving the referenced values. YAML, annotations and logs can still contain sensitive text. Check them before sharing.

### Pod metrics and graphs

Select a Pod and open **Metrics** in the details panel. The graphs show CPU in millicores (mCPU) and memory in MiB. The table shows the individual containers returned by the [PodMetrics API](https://kubernetes.io/docs/reference/external-api/metrics.v1beta1/). The live view needs `get` on that Pod in the core and `metrics.k8s.io` API groups. It checks the Pod UID before and after each metrics request.

### Graph sources

GKE connections opened through Google Sign-In or ADC default to **Cloud Monitoring · 1h**. Select **Live** to pause Cloud Monitoring queries and inspect Kubernetes readings. Kubeconfig connections always use Live, including contexts pointing to GKE.

| Source | Time range and refresh | Memory |
| --- | --- | --- |
| Cloud Monitoring · 1h | Previous hour in one-minute intervals, refreshed every minute | Mean bytes used during each interval |
| Live | From the first check while the view is open, refreshed every 30 seconds, up to one hour or 240 checks | Working set at sample time |

The node and container tables always show live readings. Their values can differ from the graphs because the two sources use different sampling windows and memory measurements. Hover, tap or use the arrow keys on a focused graph to inspect readings. Missing samples leave gaps. Leaving the view clears its samples and stops polling.

The Rust host reads [GKE system metrics](https://docs.cloud.google.com/monitoring/api/metrics_kubernetes) and converts cumulative CPU time to average cores used. Cluster graphs sum usage across reporting nodes and count nodes reporting Ready. Pod graphs sum usage across reporting containers for the selected namespace and Pod. The host checks the Pod UID before and after each query and skips intervals that began before the current Pod was created.

When Google returns no history or denies access, kubecmdr falls back to available live readings. See [Troubleshoot GKE graphs](docs/guides/google.md#troubleshoot-gke-graphs) for missing data or permission errors.

## Filter resources by namespace

Each connection starts with **All namespaces**, even when the kubeconfig context specifies one. Open the namespace dropdown in the resource toolbar, type to filter the list and check one or more names. Each change updates the table immediately. Choose **All namespaces** or clear the last check to reset. Cluster-wide resources ignore the selection and switching back restores it.

If you cannot list namespaces, type an exact namespace name and press Enter. Up to eight selected namespaces use individual Kubernetes reads over a single app subscription. Larger selections require cluster-wide list permission and use a cluster-wide watch for live updates. The native host filters those results before sending them to the table. If watching is unavailable, use **Refresh** to reload the selection.

## Develop

After `npm ci`, run `npm run tauri dev`. This starts Vite on loopback port 1420 and opens the native development window. The release build runs `npm run build:desktop` automatically to produce `dist/desktop`. Native Rust tests run independently of the browser build. The Explorer UI tests use the shared WebAssembly model. [Install the WASM tools](#build-the-browser-ui) before running them on a fresh checkout.

```sh
cargo test --locked -p kubecmdr-desktop
node scripts/build-wasm.mjs
npm test -- --run src/desktop.test.ts src/Connections.test.tsx src/Explorer.test.tsx
npm run typecheck
```

## Build the browser UI

The browser runs the shared Rust resource model as WebAssembly. Both browser modes use the Rust server for authentication, cluster reads, streaming, Deployment and StatefulSet actions and eligible YAML edits. The server embeds the web assets at build time.

With `npm ci` complete, bootstrap the web tools once from the repository root on Apple Silicon. This installs a separate stable compiler and matching WASM standard library under `target/tools`, leaving Homebrew Rust and your shell profile unchanged. Repeat after `cargo clean`.

```sh
(
  set -e
  mkdir -p target/tools
  cd target/tools
  base=https://static.rust-lang.org/rustup/dist/aarch64-apple-darwin
  curl -fsSLO "$base/rustup-init"
  curl -fsSLO "$base/rustup-init.sha256"
  shasum -a 256 -c rustup-init.sha256
  chmod +x rustup-init
  RUSTUP_HOME="$PWD/rustup" CARGO_HOME="$PWD/cargo" RUSTUP_INIT_SKIP_PATH_CHECK=yes \
    ./rustup-init -y --no-modify-path --profile minimal --default-toolchain 1.100.1 --target wasm32-unknown-unknown
)
cargo install wasm-bindgen-cli --version '=0.2.130' --locked --root target/tools --bin wasm-bindgen
```

Build and test from the root. The web build prefers those local tools and otherwise uses Cargo with the WASM target and the same CLI version on PATH. It generates bindings in `crates/wasm/pkg` before bundling `dist/web`. Run the build before the full JavaScript suite so parity tests load the current module.

```sh
cargo test --locked -p kubecmdr-model --test parity
npm run build:web
npm test -- --run
```

## Run in a local browser

After building the browser UI on your Mac, run

```sh
cargo build --locked --release -p kubecmdr-server
target/release/kubecmdr-server local
```

Open the full terminal link within 60 seconds. Keep it private because it grants access to the server's local profile. Press Enter for a fresh link for each tab or reload. Stop the server with Ctrl-C. The [local browser guide](docs/guides/local-web.md) covers trusted kubeconfig, ADC and Google Desktop client options.

## Host for a team

Build the Linux image with `docker build -t kubecmdr:test .`. The image builds its own web assets and runs `kubecmdr-server hosted --config /etc/kubecmdr/hosted.toml`. Configure a Web OAuth client, a mounted client secret, explicit allowlists and a private HTTPS proxy using the [hosted guide](docs/guides/hosted.md). Run one replica. Open the configured HTTPS origin and sign in with an allowed Google account. Hosted mode supports GKE only.

## Verify the three builds

Use the [web toolchain](#build-the-browser-ui) on Apple Silicon, Node 24.2 or newer, OpenSSL 3 or newer and a running Linux Docker engine. From the repository root run

```sh
npm ci
npm run verify
```

This runs the automated checks with synthetic data, rebuilds both frontends, the Mac app and the server, and replaces the local `kubecmdr:test` image. It exits successfully when all automated checks pass. A failure or blocked automated check returns a nonzero exit code. Record interactive checks and authorized live tests separately in the [acceptance record](docs/guides/acceptance.md). A successful automated run alone leaves `liveGke` blocked and `releaseVerified` false.

## Contributor handbook

Start with [Contributing](CONTRIBUTING.md) or the [agent instructions](AGENTS.md) ([Claude entry point](CLAUDE.md)). External merges remain on hold. Read the [CLA](CLA.md) and check the [activation record](docs/cla-activation.md) before confirming.

- Trace a request in the [architecture guide](ARCHITECTURE.md).
- Build a view with the [frontend guide](docs/frontend-guide.md) and [design system](docs/design-system.md). For packaging on Windows, see the [Windows guide](docs/guides/windows.md).
- Review the [third-party software policy](docs/open-source-policy.md) before adding dependencies. Follow [private security reporting](SECURITY.md) for sensitive findings.
- Check [branch protection](docs/guides/branch-protection.md), [review operations](docs/guides/review-operations.md) and [publication clearance](docs/guides/publication.md).
- Read the [changelog](CHANGELOG.md) and [release procedure](docs/releasing.md).
