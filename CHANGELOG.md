# kubecmdr changelog

## Unreleased

- Added a separate [CLA collection start](docs/guides/cla-review.md#collection-start-and-interrupted-writes) and checks for stale or interrupted confirmation writes. Intake stays disabled.

- Dated the [CLA](CLA.md) and [privacy notice](docs/contributor-privacy.md), listed the privacy and DPO contact and added offline retention checks. Collection and external merges remain closed.

- Prepared a [disabled GitHub CLA intake workflow](docs/guides/cla-review.md#production-staging) and extended the private storage rehearsal to check synthetic confirmation, coverage and withdrawal. No contributor action is requested.

- Added GitHub participant checks and a delivery deadline for new CLA confirmations. Published a [draft retention schedule and privacy contact](docs/contributor-privacy.md). Collection and external merges remain on hold.

- Added [GitHub CLA verification](docs/guides/cla-review.md#github-integration) for synthetic comment events, including checks for edited or deleted confirmations. Added a manual synthetic test for private Cloudflare R2 storage. Live acceptance remains disabled.

- The Mac About window now opens at 800 × 700. The license keeps its monospace font and indentation at every width on Mac and in the browser.

- Expanded the inactive [Dadasco CLA draft](CLA.md) with proposed patent, attribution, support and warranty terms. The offline verifier now rejects company grants made before the agreement takes effect.

- Proposed [GitHub comment confirmation](CLA.md#acceptance-on-github) and a [contributor privacy notice](docs/contributor-privacy.md). Synthetic checks cover comment edits, deletion and reuse across PRs. No live collection is enabled.

- Added [offline CLA verification tests](docs/guides/cla-review.md#offline-verification-rehearsal) for individual and company contributions and rechecked expiring approvals after publishing a policy result. External merges remain blocked.

- The next signed Windows installer and portable app include the same Google sign-in client as macOS. Choose **Sign in with Google** without importing a client file. See [sign-in options for older builds](docs/guides/google.md#no-built-in-client-in-this-build).

- Windows x64 source builds now support [OIDC kubeconfigs](docs/guides/oidc.md) in the desktop app and local web server. Use browser sign-in and automatic renewal with private storage or opt into sharing future refreshes with other tools. See [troubleshooting](docs/guides/oidc.md#troubleshoot-a-credential-message) if the app still asks for a static token or certificate. The [reviewed Windows dependency graph](docs/guides/oidc-runtime-review.md#windows-oidc-source-review) is pinned and the temporary source rule has been removed.

- Updated [local OIDC public key validation](docs/guides/oidc-runtime-review.md#direct-rsa-transition) to rsa 0.10.0 and removed the temporary graph exception. macOS, Windows and Linux token verification still depend on rsa 0.9.10 through openidconnect. Mac distribution remains on hold.

## [0.3.1] - 2026-12-17

- Fixed extraction of Windows build tools under Git Bash. Windows packaging now verifies that both the portable and installed apps open a window before distribution. The v0.3.0 build stopped before signing.

- Prepared Windows x64 installer and portable ZIP distribution with [publisher verification](docs/guides/windows.md#verify-a-signed-release), third-party notices and [layout worker source instructions](docs/open-source-policy.md#fluxcd-graph-intake). macOS packaging remains disabled.

- Maintainers can [check Windows signing settings](docs/guides/windows.md#check-signing-while-releases-are-locked) with release tags locked. The validator checks the required reviewer, administrator bypass and absence of stored signing secrets.

- Expanded the [draft contributor agreement](CLA.md) and added [offline checks](docs/guides/cla-review.md) for individual and organization-owned contributions. Assent remains disabled and external merges remain on hold.

- Clarified [which pod references count](README.md#check-configmap-and-secret-usage) toward ConfigMap and Secret usage and how to investigate missing readings.

- Fixed the [Mac review requester](docs/guides/review-operations.md#operate-the-mac-requester) skipping a newly authorized revision when Codex updated an earlier summary in place. The guide now covers [updating the pinned copy](docs/guides/review-operations.md#update-the-pinned-mac-copy) and [review after a branch update](docs/guides/review-refresh.md#review-after-a-branch-update).

- The [review policy workflow](docs/guides/review-refresh.md#identify-the-failed-stage) now reports which verification stage failed without exposing raw errors. Maintainers can tell when earlier approvals may still be visible.

- The [publication validator](docs/guides/branch-protection.md#check-the-live-settings) can verify the temporary pause on hosted external macOS builds with `--source-only --laptop-only`. The standard check still requires those builds to be enabled.

- [Native Codex](docs/guides/review-operations.md) is now the only PR reviewer accepted by the policy App. The direct Responses API and API-backed Codex Action are retired. All four checks remain required.

- Maintainers can [request a native Codex receipt](docs/guides/review-operations.md#operate-the-mac-requester) once per signed revision after laptop checks pass.

- On macOS, the desktop app and local web server now open [OIDC kubeconfigs](docs/guides/oidc.md) and automatically renew ID tokens when a refresh token is available. Refreshed credentials stay in Keychain by default. You can opt in to sharing them with kubectl for eligible files under `~/.kube/`.

- The [release verifier](docs/releasing.md) now checks native Codex receipts for merged PRs, including those whose branches were deleted after merge. All four policy App checks remain mandatory.

- The [code review rules](AGENTS.md#code-review-rules) cover cluster context, credentials and review automation. The policy App can [verify native Codex reviews](docs/guides/review-operations.md#native-review-verification) for explicitly selected commits. A separate security review with findings or incomplete results blocks approval. The App checks the full commit ID against the PR timeline and rejects stale or ambiguous receipts. A clean summary alone cannot clear the check.

- The policy App verifies [private laptop checks](docs/guides/review-operations.md#laptop-check-migration) for each PR revision. Quality and Dependencies run on the Mac, with external code isolated in a disposable VM and hosted external Mac builds paused.

- [YAML search](docs/guides/yaml-editing.md) now protects the draft’s undo history even when you type as soon as the editor opens.

- [FluxCD graphs](docs/guides/fluxcd.md) group sibling Pods and scaled-down ReplicaSets. Expand a HelmRelease inside its Kustomization or open its graph from the FluxCD tree.

- The dependency scanner now requires the [approved runtime graph](docs/guides/oidc-runtime-review.md) on all five targets. The temporary Mac OIDC exception has been removed. Mac distribution remains blocked.

- [Contributors](CONTRIBUTING.md#submit-and-review) can check what each signed review authorization covers. Workflow tests verify the review job separately from the other Actions checks.

- The [security policy](SECURITY.md) explains how to report a vulnerability privately through GitHub and what to do if the form is unavailable.

- The [source-only publication procedure](docs/guides/publication.md) keeps release tags locked and defers production review keys until main protection is verified. Maintainers can [check release evidence](docs/releasing.md) before tagging. Versioned builds verify the signed tag before packaging.

- [Native reviews verified in GitHub Actions](docs/guides/review-operations.md) require signed consent for each head. The sole maintainer can merge their own signed PR after the review App and three CI checks pass. External contributions remain blocked. During a [shared refresh](docs/guides/review-refresh.md), a PR with a merge conflict stays blocked while other PRs continue through review.

- Maintainers can [check source publication](docs/guides/branch-protection.md#check-the-live-settings) without Windows signing setup. The policy service rejects approval when its App ID matches the GitHub Actions issuer.

- [Windows previews](docs/guides/windows.md#maintainer-builds) now run separately from release signing, without deployment environment access or permission to request a cloud identity token. Preview builds are separate from signed releases.

- Maintainers can follow the [controlled source-only cutover](docs/guides/publication.md#controlled-source-only-cutover) when GitHub requires public visibility for specific controls. The procedure separates approval to change visibility from approval to resume work.

- The new wheel and terminal icon identifies kubecmdr on Mac, Windows and the web. Charcoal navigation and peach selections make the active resource easier to spot. Request markers and completed-container checks are purple. The [CronJob calendar](docs/guides/cronjob-calendar.md#compare-hours) uses peach through copper for individual starts.
- Mac packaging checks distribution eligibility before requesting access to the [release environment](docs/releasing.md#collect-release-evidence). Maintainers must configure the Desktop OAuth client there before building a DMG.
- Maintainers can [check release settings](docs/guides/branch-protection.md#check-the-live-settings) and generate the Windows signing identity from GitHub without changing repository settings.

## [0.3.0] - 2026-12-14

### Search and troubleshoot

- Open the [FluxCD Kustomization graph](docs/guides/fluxcd.md#explore-a-kustomization-graph) to trace ownership and external dependencies. Filter by health to find a failing Pod, then open its logs directly from the graph.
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
- Sort [HorizontalPodAutoscalers and VerticalPodAutoscalers](README.md#configuration) by the live CPU or memory usage of their target workloads. Compare those totals with scaling targets and recommendations.
- [ResourceQuotas and LimitRanges](README.md#configuration) show namespace-wide CPU and memory usage. Rows in the same namespace repeat the totals. These tables and Namespaces exclude Pending Pods even if a container has started.
- Sort [ConfigMaps and Secrets](README.md#configuration) by the CPU or memory usage of running Pods that reference them. Each Pod counts once per row, even if it references the same object several times. Secret values stay masked.
- [Local timestamps](README.md#read-local-timestamps) include seconds and a time zone. Raw YAML, JSON and log text keep their original timestamps.
- New guides explain how to [trace HTTP and gRPC routes](docs/guides/routes.md) and [check CronJob starts across a maintenance window](docs/guides/cronjob-calendar.md#which-starts-affect-the-color).

### Builds and distribution

- **macOS distribution remains on hold** pending review of [ten Apple dependencies](docs/open-source-policy.md#cargo-inventory-restrictions). Windows and hosted builds have separate checks. [Windows release builds](docs/guides/windows.md#verify-a-signed-release) require trusted signatures.
- The [dependency checks](docs/open-source-policy.md#run-and-interpret-the-checks) verify package versions, checksums, license notices and required source archives. They enforce development-only restrictions and verify that the hosted image excludes `media-types`.
- The [FluxCD graph dependency review](docs/open-source-policy.md#fluxcd-graph-intake) covers 21 pinned packages. The layout worker requires verified sources, an EPL-2.0 notice and source availability instructions before distribution.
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
