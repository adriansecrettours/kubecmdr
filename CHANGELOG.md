# kubecmdr changelog

## Unreleased

- Added [Pod shells](README.md#pod-shells) in the desktop apps and local browser. Start a terminal from a running container and keep multiple sessions open while navigating the cluster.
- Added [search in YAML and Pod logs](README.md#search-yaml-and-pod-logs). Find text in unsaved drafts, jump between log matches or filter live logs to matching lines.
- Added sortable [CPU and memory columns](README.md#compare-cpu-and-memory) to PodDisruptionBudgets. Each row totals the running pods selected by that budget.

- Added [Wrap lines](README.md#read-long-log-lines) to Pod logs. Turn it off to scroll horizontally while following logs. The app remembers your choice locally.

- Added [TCP port forwarding](README.md#forward-a-tcp-port) from Pods and Services in the Mac app and local browser. Green buttons show local ports. Manage active connections under **Network → Port Forwards**.
- Added [resource type search](README.md#find-a-resource-type) to the collapsed sidebar menu. The sidebar starts at 220px. Its visibility, separate desktop and narrow-screen widths, and the details panel height now survive restarts, including local browser server port changes.
- Standardized [local timestamps](README.md#read-local-timestamps) across views with seconds and a short time zone. Table timestamps stay on one line.
- Added compact, sortable CPU and memory readings for nodes, workloads, namespaces and networking resources. Shared status badges now distinguish scheduled and suspended CronJobs.

- Changed **Prepare next release** to propose the version and dated notes on a fresh branch. The run opens a draft PR when configured or provides a link to create it.

- Added [Restart, Scale and Delete for StatefulSets](README.md#deployment-and-statefulset-actions), with separate permission checks, exact name confirmation for deletion and warnings about volume claim retention.
- Added **Browse Files** for filesystem PVs and PVCs. A temporary Job mounts the claim read-only in a separate viewer. Hosted access requires an operator allowlist.
- Added local recovery for released volumes with the Retain policy. Users confirm temporary rebinding and can choose a trusted namespace if the original was deleted. The PV table keeps the saved claim name and namespace visible after cleanup.
- Documented how to [trace HTTP and gRPC requests](docs/guides/routes.md), compare Gateway reports and diagnose partial route inventories.

- Limited PR Quality to unit tests and static checks. Full integration and platform tests now gate versioned packages.
- Skipped the hosted dependency build and scan on PRs that leave dependency inputs unchanged. The Dependencies summary lists the files behind each decision and links to their diffs. Daily and versioned scans still run in full.
- Removed the one-time setup exceptions. Every PR now requires the trusted scanner and changelog from its base commit.
- Kept macOS distribution on hold while allowing verified Windows and hosted builds without Apple dependencies.
- Reused the scanned hosted image for HTTPS checks, parallelized Windows tests and packaging, and cancelled superseded PR runs.

- Removed media-types from hosted images and verified the remaining filesystem on each architecture with support for BuildKit’s empty working directory layer.
- Restricted eleven Cargo dependencies to inventory or identifier metadata, added compiler and payload checks, and expanded third-party credits for macOS bindings.
- Added verified Debian sources and notices for netbase, base-files and ca-certificates, with hosted image checksums and recipient download verification.
- Required the original licenses, supplemental notices and credits for `brotli-decompressor` and `minimal-lexical`.
- Added upstream credits to the Brotli decoder and float parser notices.
- Required both MIT and Apache-2.0 notices for five Cargo versions and pinned the hash of each license file.
- Included all four embedded math permission notices from `minimal-lexical` in the third-party notices.
- Approved three Rust subcrates and two Debian timezone packages with checks for upstream grants, image identity and application layer contents.
- Approved `cesu8` 1.1.0 under MIT and restricted `stackback` 0.0.2 to development use.
- Approved 11 more Cargo packages, including five with required MPL source delivery.
- Added checksum-verified source archives and extraction instructions to the release evidence for MPL-2.0 crates.
- Approved another 71 package versions. Web and desktop builds and artifact checks now reject runtime use of 38 development-only packages.
- Added the second approved dependency batch and embedded notices for math routines, benchmarks and Wayland protocols.
- Restricted dependency approvals to reviewed versions, checksums and license choices. Generated notices now include nested license files.
- Added checksum-verified license texts and attribution records for locked dependencies and the hosted Debian image.
- Updated Tauri to 2.13.1 and switched the hosted image to a statically linked server on Distroless Debian 13. The runtime no longer includes a shell or package manager.
- Added contributor guides and dependency checks that block unreviewed licenses, including in the hosted image.
- Clarified [which CronJob starts affect the calendar](docs/guides/cronjob-calendar.md#which-starts-affect-the-color) and how to check maintenance windows across two hours.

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
