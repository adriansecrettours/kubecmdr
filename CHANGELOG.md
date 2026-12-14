# kubecmdr changelog

## Unreleased

- Added sortable [CPU and memory columns](README.md#configuration) to ConfigMaps and Secrets. Running pods count once per row, even with multiple references to the same object.

- Added sortable [CPU and memory columns](README.md#configuration) to ResourceQuotas and LimitRanges. These tables and Namespaces now exclude Pending pods even when a container has started.

- Added sortable [CPU and memory readings](README.md#configuration) to HorizontalPodAutoscalers and VerticalPodAutoscalers alongside scaling targets and recommendations.

- Added an interactive [FluxCD Kustomization graph](docs/guides/fluxcd.md#explore-a-kustomization-graph) with resource health, ownership, external dependencies and direct access to Pod logs.

## [0.3.0] - 2026-12-14

### Search and troubleshoot

- Open a [Pod shell](README.md#pod-shells) from **Containers** in the Mac or Windows app or a local browser. Each running container can have its own terminal tab. Sessions stay open as you switch namespaces. Hosted sessions do not offer shell access.
- Press **Cmd+F** or **Ctrl+F** to [search YAML and Pod logs](README.md#search-yaml-and-pod-logs), including unsaved YAML edits. Filter live logs for `timeout`, then switch to **Find** to read the surrounding lines without losing your search.
- Turn off [**Wrap lines**](README.md#read-long-log-lines) to scroll across long log entries while **Follow** stays on. kubecmdr remembers your choice.
- [Forward a TCP port](README.md#forward-a-tcp-port) from a Pod or Service to `127.0.0.1` in the Mac app or local browser. Copy addresses and stop connections under **Network → Port Forwards**. Switching clusters or disconnecting stops active forwards.

### Manage workloads and storage

- Use the [Actions menu](README.md#deployment-and-statefulset-actions) to scale or delete Deployments. StatefulSets now support restart, scale and delete. Each action checks your permissions. Deletion requires the exact workload name. Review the StatefulSet’s claim retention policy before scaling down or deleting it.
- Use [**Browse Files**](README.md#browse-persistent-volumes) on a filesystem volume or claim to inspect files through a temporary Job with a read-only mount. [Hosted sessions](docs/guides/hosted.md#volume-browser) support bound volumes only and require the operator to allowlist the cluster and namespace.
- On desktop and local web, [browse released volumes](README.md#browse-a-released-volume) with the `Retain` policy. If the original namespace is gone, choose a trusted replacement. Confirming the temporary binding permanently replaces the old claim reference.

### Navigate and compare resources

- [Find a resource type](README.md#find-a-resource-type) from the toolbar with the sidebar hidden. kubecmdr restores sidebar visibility, separate widths for desktop and narrow screens, and the details panel height across restarts.
- [Sort by CPU or memory](README.md#compare-cpu-and-memory) across nodes, workloads, namespaces and networking resources. PodDisruptionBudgets show the total usage of the running Pods each budget selects. Status badges distinguish scheduled and suspended CronJobs.
- [Local timestamps](README.md#read-local-timestamps) include seconds and a time zone. Raw YAML, JSON and log text keep their original timestamps.
- New guides explain how to [trace HTTP and gRPC routes](docs/guides/routes.md) and [check CronJob starts across a maintenance window](docs/guides/cronjob-calendar.md#which-starts-affect-the-color).

### Builds and distribution

- **macOS distribution remains on hold** pending review of [ten Apple dependencies](docs/open-source-policy.md#cargo-inventory-restrictions). Windows and hosted builds have separate checks. [Windows release builds](docs/guides/windows.md#verify-a-signed-release) require trusted signatures.
- The [dependency checks](docs/open-source-policy.md#run-and-interpret-the-checks) verify package versions, checksums, license notices and required source archives. They enforce development-only restrictions and verify that the hosted image excludes `media-types`.
- [Pull requests](CONTRIBUTING.md#prepare-a-workstation) run static checks and unit tests. The dependency report lists changed files and explains why the hosted scan ran or was skipped. Daily and versioned scans still run in full.
- [**Prepare next release**](docs/releasing.md#prepare-a-version-pr) proposes version changes and dated notes on a fresh branch for review. Versioned builds run integration and platform tests before packaging.

## [0.2.0] - 2026-12-13

- Published the [Apple Silicon DMG](https://github.com/dadasco/kubecmdr/releases/tag/v0.2.0). The [Windows downloads](docs/guides/windows.md) were rebuilt from a later commit with a preview certificate.
- Search Routes by host, path or backend and compare Service addresses and ports.
- Read the latest resource condition and restart a Deployment after a permission check and confirmation.
- Sign in to Google with the Desktop OAuth client bundled in new Mac installers. Custom clients remain available under Advanced.
- Browse Pod files with explicit consent and review YAML patches before applying them to existing resources.
- Plan maintenance with the weekly CronJob calendar. Trace FluxCD health from sources to Pods and find events in a single view.
- Inspect workload health, node allocation, container status, live usage and previous Pod logs. Compare configuration resources and reveal individual Secret values temporarily.

## [0.1.0] - 2026-12-12

- Published the [Apple Silicon DMG and SHA-256 checksum](https://github.com/dadasco/kubecmdr/releases/tag/v0.1.0). See the [original acceptance record](docs/guides/acceptance.md) for verified features and outstanding live checks.
