# kubecmdr acceptance record

## Desktop top bar

Open Connections on Windows and macOS. Check that the logo starts 12 px from the left on Windows and clears the window controls on macOS (92 px from the left). Drag the window by the logo and check that the top bar buttons still respond.

## Native OIDC

Use the [OIDC setup guide](oidc.md) for trusted files. Run the host scenarios on both macOS and Windows x64 with the web and desktop bundles built, using local loopback listeners and temporary homes.

```sh
cargo test --locked -p kubecmdr-local -p kubecmdr-desktop -p kubecmdr-server oidc_hosts
npm test -- --run src/Connections.test.tsx src/OidcRecovery.test.tsx
```

The fixtures use synthetic TLS services, a simulated browser and a simulated credential store. They exercise renewal across tabs, explicit file sharing, external replacement, identity revocation, cancellation and hosted denial. Confirm that each host suite actually runs tests. A zero-test result leaves that host unverified.

### Automated results for PR #100

On 17 December 2026, [Windows x64](https://github.com/dadasco/kubecmdr/actions/runs/50144232920/job/154624441888) and [macOS](https://github.com/dadasco/kubecmdr/actions/runs/50144232920/job/154624441487) passed both UI builds, 490 frontend tests and all five OIDC host tests on `2b4b1c1`. Each runner also passed the separate 16 KiB credential round trip using its native store. Windows passed the junction and access control tests. The optional encrypted-file test still needs a disposable Windows profile with EFS enabled and an existing certificate.

### Native smoke checks

Interactive checks remain pending on both operating systems. Use a disposable OS account with an unlocked credential store, a synthetic HTTPS issuer and a test cluster. Repeat the flow separately for desktop and local web. Keep credentials, launch URLs and callback parameters out of reports.

1. Run `cargo test --locked -p kubecmdr-local private_native_round_trip -- --ignored`. Confirm one test passes and the temporary credential is removed.
2. Select a token-free OIDC context. Confirm the default browser opens only on request. Cancel, switch contexts and verify that completing the old prompt cannot connect. Return and complete a fresh sign-in.
3. Trigger renewal with a short-lived ID token and a large rotating refresh grant. Confirm the kubeconfig stays unchanged. Quit the host completely, restart and reconnect. Verify renewal succeeds without another prompt and the other profile still requires sign-in.
4. Enable sharing for an eligible test file. Verify only the selected user’s token fields change on the next renewal. Disable sharing and verify later renewals leave the file unchanged.
5. Disconnect and verify streams close. Disconnecting or removing a shortcut retains saved tokens. Sign out at the test issuer, revoke test grants and dispose of the account, its credential store and test files. Confirm no test sessions or credentials remain. Record the OS, host, revision and outcome.

On 14 December 2026 the original implementation passed callback checks in headless Chrome and shared-file reads with kubectl 1.37.4 against disposable services. With a relative issuer CA path, kubectl needed to run beside the kubeconfig. Those checks did not cover native browser launch, real Keychain access or a live identity provider.

### OIDC dependency checks on 15 December 2026

Compared with main at `b13c412`, only the Apple Silicon desktop [runtime graph](../../policy/runtime-graphs.json) changed. The Mac app now uses the existing OpenID Connect and cryptographic crates for discovery and token verification. The local provider also uses the existing YAML scanner and filesystem crates to edit shared files. The lockfile adds dependency edges without adding package versions.

The offline normal and build graph gained 54 packages. Their archive checksums matched existing approvals. The release compiler trace with `custom-protocol` contained all 294 expected runtime units, including 61 newly used at runtime. The additional build scripts and procedural macro came from libm, curve25519-dalek, num-bigint-dig, thiserror and thiserror-impl. The linked system libraries matched the main build. The Windows, Linux and WASM graph hashes stayed unchanged. These local checks leave the [Apple distribution holds](../open-source-policy.md#cargo-inventory-restrictions) in effect.

## v0.2.0 desktop release

On 13 December 2026, the [v0.2.0 release](https://github.com/dadasco/kubecmdr/releases/tag/v0.2.0) received new Windows assets. The Windows downloads were rebuilt from [`e73a5c2`](https://github.com/dadasco/kubecmdr/commit/e73a5c22df60226e190b9a7ff17515957e38e32a) in [run 49105319517](https://github.com/dadasco/kubecmdr/actions/runs/49105319517). They replaced the unsigned files. The checksums for the self-signed builds do not apply to the earlier files. The tag and [macOS build](https://github.com/dadasco/kubecmdr/actions/runs/49091542643) remain at `856c3f0`.

| Platform | Checks and results |
| --- | --- |
| [Apple Silicon Mac](../../README.md#build-the-mac-app) | The [DMG build](https://github.com/dadasco/kubecmdr/actions/runs/49091542643) passed 132 UI tests and the native tests. The mounted app passed identity, version, architecture and signature checks. The downloaded image passed `hdiutil verify`. |
| [Windows x64](windows.md#verify-v020) | The runner verified the self-signed portable EXE, installer and installed app, checked startup and compared the payloads before uninstalling. Independent Authenticode verification matched both downloads to the same public certificate. The two EXEs, their checksum files and the public certificate matched the published SHA-256 digests. |

The Windows signatures establish integrity against the preview certificate. They carry no public publisher trust or trusted timestamp. The original tag predates [the packaging fix](https://github.com/dadasco/kubecmdr/pull/24) and [the signing workflow](https://github.com/dadasco/kubecmdr/pull/26).

These desktop checks did not cover interactive Google sign-in, live Kubernetes or the hosted browser.

## Resource menu and panel preferences · 13 December 2026

Component tests in `src/Explorer.test.tsx` simulate restarts by remounting the app with shared test storage. They cover separate sidebar widths, desktop visibility, details height, reset, smaller windows and keyboard search. Run `npm test -- --run Explorer.test.tsx` to repeat them.

The local server integration test starts two server instances with different ports and the same temporary profile. It verifies all four settings, a single-panel reset, invalid updates and tab authentication. On macOS, run `cargo test -p kubecmdr-server --test local layout_survives`.

A release binary check with a temporary Mac home directory restored all four preferences through the launch API after a process restart on a different random port.

For a manual check in local browser mode, restart the server between runs and open the new terminal link. Confirm that the port has changed.

1. Select Pods, filter the sidebar to `pod`, hide it, then search for Nodes in the toolbar dropdown. Press Escape and verify that Pods remains selected. Reopen the dropdown, type `NoD` and press Enter. Verify that Nodes opens and the sidebar retains its original filter.
2. Resize the sidebar and details panel. Hide the sidebar and restart. Confirm the sidebar stays hidden, then show it and select a row. Check both saved sizes.
3. Open and resize the narrow-screen overlay. Return to a wide window and verify that the desktop width and expanded state are unchanged.
4. Double-click each divider to reset it. Restart and check the [default sizes](../../README.md#resize-and-restore-panels) in a window large enough to fit them.

## Routes by hostname · development checks on 13 December 2026

- [Network → Routes](../../README.md#find-a-route) tests verified one row per hostname, separate methods on the same path, both gateway statuses on a shared matcher, listener scope, keyboard inspection and pagination by hostname.
- TypeScript and all 267 frontend tests passed using the rebuilt WASM model. Route checks used fixtures. No live cluster was used.

## ConfigMap and Secret usage

Use a test namespace with known pod references and fresh metrics. Keep Secret values masked throughout the check.

1. In **Workloads → Pods**, record CPU and memory for the running pods that reference a test ConfigMap or Secret. Include a pod with two references to the same object. Exclude completed and pending pods.
2. In [ConfigMaps or Secrets](../../README.md#check-configmap-and-secret-usage), compare the row with the sum of those readings from the same sampling interval. Count each pod once. Check that a same-named object in another namespace has its own total.
3. Sort by each usage column. Verify that missing readings stay last and that a row with no running references shows dashes. At narrow widths, scroll horizontally and check that the indicators stay on the same line as the readings.

## Resource status · development checks on 12 December 2026

- [Resource status](../../README.md#read-resource-status) model tests cover time zone offsets, ties, missing or invalid timestamps, phase fallback, deletion and sorting by the displayed label.
- The Explorer test uses simulated updates to check column visibility, mixed rows, search, condition colors and accessible labels. No live cluster is required.

## Services list · development checks on 12 December 2026

- [Network → Services](../../README.md#services) tests verified sorting by type, dual-stack and headless addresses, ExternalName targets, duplicate external IPs, mixed protocols and NodePort mappings.
- A simulated watch using the WASM model replaced Pending with an assigned hostname while Status stayed LoadBalancer. A custom Service in another API group kept its generic columns.
- The branch passed 240 Rust tests, 254 frontend tests, six Node checks, Rust formatting, TypeScript and both web and desktop UI builds. The hosted image test requires a separate HTTPS harness and was skipped. No live cluster was used.

## Pod inspector · development checks on 12 December 2026

- The [Pod inspector](../../README.md#pod-details) passed tests for container state matching, failed scheduling, delayed refreshes, replacement UIDs, environment masking, projected volume filtering and keyboard focus.
- A simulated Kubernetes API verified previous-instance log requests, rejection of follow with previous logs and rejection of a replacement Pod during log setup. Frontend tests covered late log output, missing metrics, YAML actions and the separate Files access prompt.
- The integrated branch passed 215 frontend tests, TypeScript checks, desktop and web builds and 217 Rust tests. The hosted streaming test requires the image harness and was skipped.
- The nine diagnostic tabs passed Chrome fixture checks at 390px and 1280px before integrating the existing Files tab. Live cluster and native window verification remain open.

## Pod list · development checks on 12 December 2026

- The [Pod list](../../README.md#pod-list) passed fixture checks for container states, keyboard and pointer inspection, controller and port display, numeric usage sorting, and selection across refreshes.
- A simulated Kubernetes API exercised paginated PodMetrics lists, namespace isolation, denied requests and cancellation. The UI tests also covered unavailable readings and Pod replacement when metrics omit a UID.
- The web and desktop UI builds, TypeScript checks, 195 frontend tests and 153 Rust tests across the model, core, cluster and engine crates passed on the isolated branch.
- Live cluster verification remains open. Compare CPU and memory with a recent Metrics API sample, switch namespaces and verify that a missing metrics permission leaves the Pod watch running.

## Live YAML editing · development checks on 12 December 2026

- The Mac app and local browser changed a Deployment against a simulated Kubernetes API. Each Apply produced one persistent patch. Hosted router tests checked that editing requires explicit operator opt-in, independent of Pod Files.
- The integrated workspace passed 201 Rust tests and 158 frontend tests. The hosted streaming test requires a separate image harness and was skipped. TypeScript, desktop UI and web builds passed.
- See [Edit resource YAML](yaml-editing.md) for permissions, recovery after a lost reply and the scenarios that still need live verification. These checks did not change a live cluster.

## Pod Files · development checks on 12 December 2026

- The 21 Pod Files React tests passed with fixtures, including escaped text, paged YAML, binary metadata, scoped errors and discarded late totals.
- Targeted Rust tests passed for the desktop owner and error packet, local HTTP routes, hosted defaults and an opted-in synthetic hosted tab. They checked consent, cancellation and sanitized failures. The engine fixture also confirmed Logs issued no exec after Files consent.
- Directory commands produced valid records in isolated read-only Docker containers with Debian bookworm-slim GNU tools and with the BusyBox 1.37.0 fallback.
- Live Kubernetes exec remains unverified, including RBAC denial and shell-free or tool-free workloads. The Docker checks exercised utilities directly. The hosted route used synthetic access.

## Connection-scoped port forwarding · 13 December 2026

| Check | Result |
| --- | --- |
| Initial feature branch before integration | **Pass**. Web and desktop frontend builds, TypeScript and 259 Vitest tests passed. The locked offline Rust workspace suite passed 208 tests. Its hosted HTTPS image test was ignored because it requires the separate image harness. |
| Synthetic hosts and cluster API | **Pass**. Fixture tests covered Pod and Service controls, cross-namespace navigation, blocked browser opening, copy, stop, reconnecting, terminal notices and unsupported hosts. Real loopback sockets against a synthetic API exercised simultaneous clients, port conflicts, reuse and cancellation. |
| Browser interaction with a sample host | **Pass**. Started forwards from Pod and Service buttons with automatic and explicit ports. Escape returned focus to the port. Network showed both forwards and stopping one left the other running. |
| Mac app against a disposable cluster | **Unverified**. No disposable cluster was available. |
| Local browser against a disposable cluster | **Unverified**. No disposable cluster was available. |

For each unverified host, forward one Pod and one selector-backed Service. Check real application responses from two simultaneous clients, automatic allocation, an explicit port and an occupied port. Change namespace and confirm both entries remain in **Network → Port Forwards**. Stop one, reuse its port immediately, then switch clusters and confirm the remaining listeners and streams close.

## Version 0.1.0 · 12 December 2026

[Build revision `d0ea0f2`](https://github.com/dadasco/kubecmdr/commit/d0ea0f2da736c2833aa39488582b52fd833c97ab) includes GKE history. The [private GitHub Actions run](https://github.com/dadasco/kubecmdr/actions/runs/48971616190) passed. The historical installer is no longer available for download.

| Check | Result |
| --- | --- |
| Local automation | All 13 stages of `npm run verify` passed, including 104 Rust tests, 94 Vitest tests and six Node tests. The hosted HTTPS test ran separately in the proxy stage. |
| Desktop installer | Local and GitHub builds mounted the image read-only and checked the app identity, version, architecture, minimum macOS version, Applications link and signature. The app is ad hoc signed and unnotarized. |
| Browser builds | The WASM build, embedded web assets, Linux image and authenticated HTTPS subscription passed. The hosted test used synthetic identities to check cross-user denial, Pod updates and logout. |
| Live Google API check | At 12:54 CET the Rust provider verified the saved ADC identity, resolved the selected GKE cluster and returned 60 one-minute samples each for CPU, memory and ready nodes. A separate read-only API check confirmed container CPU and memory data. |
| Graph behavior | Browser fixtures covered cluster and Pod charts and switching to Live. Automated tests covered Pod UID reuse, creation time, missing series, permission failures, polling and cancellation. Kubeconfig connections skipped Cloud Monitoring. |

The live check exercised the native provider during development. Interactive Google sign-in, renewal, live Pod history and the full Kubernetes walkthrough remain [separate checks](#authorized-live-checks). The automated verifier always reports `liveGke` as blocked and `releaseVerified` as false. It does not evaluate manual evidence.

## Earlier verification · 12 December 2026

All 13 automated checks passed on revision `b62bbe2` at 11:14 CET. The earlier run on `9e2f103` also passed. Its 10:45 CET rerun included the additional Node runtime check. Earlier interactive checks without exact times took place on the same date.

| Environment | Versions |
| --- | --- |
| Apple Silicon | macOS 27.2.1 arm64, Safari 27.2, Chrome 158.0.8127.109 |
| Build tools | Rust and Cargo 1.100.1, wasm-bindgen 0.2.130, Node 26.15.0, npm 11.21.3, Vite 8.4.2, Vitest 4.1.12 |
| Image checks | Docker CLI 29.10.2, Colima Linux arm64 engine 29.5.2, OpenSSL 4.1.1 |

## Review fixes on `b62bbe2`

| Check | Result on 12 December 2026 |
| --- | --- |
| Release server and production WASM, 11:07 CET | **Pass**. With an isolated home, empty tool path and synthetic client certificate, the first Pod list showed CrashLoopBackOff, 1/2 ready and 5 restarts before any watch event. The fixture omitted both type fields on the item. On `286ed17` it had shown Running with no readiness or restarts. |
| Release access checks, 11:07 CET | **Pass**. A wrong CA returned `tls` before HTTP. Verified requests were limited to discovery and a namespaced Pod list, all GETs. Secrets were filtered. The mixed exec context was rejected without execution. The input file was unchanged and the server stopped cleanly. |
| Automated application checks | **Pass**. Six Node tests, both Vite builds, Rust formatting, 77 workspace tests, TypeScript, 28 Vitest tests, the Mac bundle and strict deep signature check, and the release server build passed. A scan found no fixture credentials or private key markers in the seven Vite artifacts. |
| Linux arm64 image and HTTPS proxy, 11:14 CET | **Pass**. Docker built `kubecmdr:test` (`8989e9658ca5`). Release assets, authorization start and forged session rejection passed. The separate authenticated stream test passed with synthetic identities, cross-user denial, Pod changes and logout. |
| Synthetic credentials and session cleanup | **Pass**. Replacing ADC in the same window prevented further Cloud requests. Concurrent reuse of the reverified source shared a single refresh. A failed profile save after Keychain deletion evicted cached access and allowed retry. A mounted explorer stopped evaluating after sibling logout. Both browser modes attempted server cleanup after failed checks. |
| Kubernetes and Google fixtures | **Pass**. Deployment and Pod health, watch updates without type fields, redirect refusal, TLS versus unreachable endpoints, cyclic cursors, cumulative list size, disabled API guidance, idle OAuth connections and grants without refresh tokens were exercised. |

Lists have a 60 MiB cumulative limit on normalized JSON including page metadata and a maximum of 4,096 pages. Oversized results require a narrower selection. The browser also stops retrying oversized frames. The portable model reads typed Pod and replica status fields while preserving full JSON for reconciliation and dynamically discovered resources. The built-in view registry assigns navigation sections by API group and kind.

These checks used synthetic data. The Mac GUI, Safari and Chrome walkthroughs below retain their original revision numbers. The new browser expiry test used React with simulated timers. The release WASM smoke test ran outside a browser.

## Reproduce the automated checks

Set up the [Mac and WASM tools](../../README.md#build-the-browser-ui) and start the Linux Docker engine. In the repository root run

```sh
npm ci
npm run verify
```

The verifier prints each result. A failed prerequisite blocks dependent steps so a previous build cannot stand in for missing assets. A successful automated run leaves `liveGke` blocked and `releaseVerified` false. Interactive checks must be recorded separately.

Run `npm test -- --run src/Explorer.test.tsx -t "shows one Events"` to check the [Events menu](../../README.md#find-a-resource-type). The tests verify that the sidebar and toolbar each show a single **Events** entry. Selecting it uses `events.k8s.io/v1` when both APIs are advertised and core `v1` when only the core API is advertised.

### Earlier automated run on `9e2f103` with the Node runtime check

| Expected result | Actual result |
| --- | --- |
| Install locked dependencies and build both frontends before workspace tests | **Pass**. Vite produced `dist/desktop` and `dist/web`. Only the browser bundle needs WASM. |
| Validate both implementations of the shared resource model | **Pass**. Rust formatting and 69 workspace tests passed. TypeScript and all 25 Vitest tests passed. Native and WASM tests used the same fixture for sorting, filtering, updates and delayed deletion of an old UID. |
| Build standalone arm64 releases | **Pass**. Strict deep signature verification passed for the ad hoc signed `target/release/bundle/macos/kubecmdr.app`. The local server is `target/release/kubecmdr-server`. The app is unnotarized. |
| Validate packaging, build the local image and test HTTPS | **Pass**. All six Node tests passed, including rejection of a runtime without `import.meta.main`. Docker built `kubecmdr:test` (`4413a8b0c272`). The image checks ran the hosted stream harness separately, the only test skipped by the workspace command. |

## Fixture evidence by mode

### Mac app

| Revision and credential | Expected result | Actual result |
| --- | --- | --- |
| `81b69a8`, empty home | Launch with no development server, Kubernetes CLI or Google setup | **Pass**. Launch Services opened Connections without selecting a cluster. Missing ADC was reported. This exercised the Finder launch path via `open -n`. |
| `81b69a8`, synthetic kubeconfig | Diagnose a failing Pod against a verified HTTPS fixture | **Pass**. Native file selection worked. The restart count rose from 3 to 4. The UI showed CrashLoopBackOff, YAML, an event, two containers, streaming logs, Stop, a Widget and a Node. The trace contained only GET requests, a 200-line log tail and no Secret reads. |
| `622515f`, synthetic default context | Open the renamed app and connect by explicit selection | **Pass**. Launch Services opened kubecmdr in an isolated home. The Pod restart count updated from 3 to 4. |
| `9e2f103`, mixed token and exec, 10:43 CET | Reject executable credentials even with a static token | **Pass**. Launch Services opened the Mac app with an isolated home. Selecting the mixed context in the GUI displayed Google Cloud guidance. The execution marker was absent. |
| `9e2f103`, wrong CA, 10:43 CET | Reject the untrusted endpoint before HTTP | **Pass**. The GUI reported a generic network error. No HTTP request reached the fixture. |
| `9e2f103`, client certificate, 10:43 CET | Connect over mutual TLS and preserve the configuration | **Pass**. The Mac app displayed the Pod list. The fixture saw only discovery and Pod GET requests. The kubeconfig bytes matched the original after all three selections. |

### Local browser

| Revision and credential | Expected result | Actual result |
| --- | --- | --- |
| `622515f`, synthetic kubeconfig | Load the production web UI and exercise the WASM explorer in Safari and Chrome | **Pass**. Each browser used a separate launch link, selected the default context and displayed the live Pod update, YAML, streaming logs, Stop, Widget and Node. The in-app browser also showed an event and removed the launch fragment. |
| `791b29f`, synthetic Desktop client, 10:37 CET | Accept one link, reject replay, issue another on Enter and stop cleanly | **Pass**. The release executable used a temporary home and empty tool path. It bound to loopback, rejected replay, issued a distinct link, started and cancelled a sign-in attempt locally and exited on Ctrl-C. |
| `791b29f`, synthetic client certificate and mixed token plus exec, 10:37 CET | Require verified TLS and preserve input files | **Pass**. Mutual TLS succeeded. Discovery issued only GET requests and filtered Secrets. A wrong CA failed before HTTP, though the server reported a generic network error. The mixed context was rejected without execution. File bytes were unchanged. |
| `791b29f`, synthetic tab sessions | Isolate tabs and reject unauthenticated or cross-origin requests | **Pass**. Router and client tests covered launch expiry, missing credentials, reload, cancellation and logout. One disconnect preserved the other tab. Forget cleared both tabs for the same account. |
| `9e2f103`, Safari with client certificate, 10:44 CET | Disconnect, reject replay, renew access and log out on reload | **Pass**. Safari displayed the Pod list. Switch cluster returned to Connections and disconnect succeeded (200). Replay failed (401). A fresh link issued with Enter restored access (200). Reload sent logout (200) and required a new link. |
| `9e2f103`, Chrome with client certificate, 10:44 CET | Disconnect, reject replay, renew access and log out on reload | **Pass**. Chrome displayed the Pod list. Switch cluster returned to Connections and disconnect succeeded (200). Replay failed (401). A fresh link issued with Enter restored access (200). Reload sent logout (200) and required a new link. |

Both 10:44 sessions used a temporary loopback tracing proxy to the release server with an isolated home and a mutual TLS fixture. During navigation to the replayed link, Chrome sent a best-effort `pagehide` logout. Safari's first observed logout was on reload. These checks renewed local launch links. Google credential renewal remains blocked.

### Hosted browser

| Revision and credential | Expected result | Actual result |
| --- | --- | --- |
| `791b29f`, release image with disposable client configuration | Serve assets behind a trusted HTTPS proxy and reject synthetic login | **Pass**. The proxy served the UI and compilable WASM. Authorization started without following the Google URL. The service rejected forged cookies, cross-origin requests and alternate issuer configuration. |
| `791b29f`, separate test build with signed synthetic OIDC identities | Stream through HTTPS with two users | **Pass**. A subscription received a Pod snapshot, update and delayed deletion. The other user could not reuse the subscription. Logout ended the open stream. Only the test build used the synthetic identity provider and cluster. |
| `791b29f`, signed synthetic OIDC identities | Enforce user, tab and destination boundaries | **Pass**. Rust tests rejected invalid identities, foreign handles, local providers, disallowed projects and endpoints. Sibling tabs survived one tab closing. Logout and expiry cancelled sessions and a fresh server rejected previous credentials. |

### Shared behavior and remaining coverage

| Expected result | Actual result |
| --- | --- |
| Handle failures without mixing users or resources | **Pass**. Tests covered denied reads, manual namespace entry, interrupted watches, expired versions, late frames after switching, stale UIDs, UID-linked events and log cancellation. Untrusted YAML rendered as text. Mock traces checked permitted reads and absence of Secret requests. |
| Keep credentials in the host | **Pass** for synthetic checks. Changed ADC identity and unavailable identity verification stopped access. Mock refresh and private-route denials passed. Tests checked redaction in host replies, saved profiles and errors. A scan found no test token, refresh token, client secret or private key markers in either Vite output. |
| Repeat the complete walkthrough on the hosted release | **Blocked**. Hosted Pod details, events, Node, custom resources, log controls and restart during a live stream require an authenticated hosted session. The release rejects synthetic identities. |

## Authorized live checks

Use the [Google setup guide](google.md) or [hosted configuration](hosted.md) with an authorized test cluster.

1. Connect, switch namespaces and list Pods.
2. Open **Cluster → Info** and check **Cloud Monitoring · 1h** for ready nodes, CPU and memory. Select **Live** and check the node table.
   - Verify the [workload charts](../../README.md#find-workloads-by-status) cover all namespaces. Select a nonempty status by mouse and keyboard. Confirm the matching list opens, narrow it by namespace and name, refresh, then clear the status filter.
   - Open the [CronJob calendar](cronjob-calendar.md). Compare an hour with the matching CronJobs’ schedules and time zones. If frequent jobs are present, verify their counts appear in the hour details but do not affect the cell color. Narrow the namespace and confirm both the grid and the job list update.
   - Compare [node bars](../../README.md#read-node-cpu-and-memory-bars) with the requests and limits of assigned, nonterminal Pods. Check partial limits and values above capacity when present.
   - With a restricted test identity, confirm that inaccessible kinds show **Unavailable** and permitted kinds remain visible. If Pod listing is denied, verify that node usage remains visible when permitted and allocation values show dashes.
3. Open **Metrics** on a running Pod. Compare its history with the same namespace and Pod in Google Cloud Monitoring. Check that the graph excludes intervals before Pod creation.
4. Repeat after credential renewal, switch accounts and confirm the previous view is cleared. Check local Keychain reopening where applicable.
5. For hosted mode, use two users and separate tabs. Restart during streaming and verify that sign-in is required again.

| Mode | Credential | Result |
| --- | --- | --- |
| Mac app | Google Sign-In | **Blocked**. No authorized Desktop client and test account. |
| Mac app | Local user ADC | **Partial**. Native provider identity, GKE metadata and cluster history passed. The complete app walkthrough remains open. |
| [Local browser](local-web.md) | Google Sign-In | **Blocked**. No authorized Desktop client and test account. |
| Local browser | Local user ADC | **Pending**. The native provider check did not exercise the local browser session. |
| Hosted browser | Individual Google Sign-In | **Blocked**. No configured test Web client, authorized users or private GKE test environment. |

The successful ADC check covers the selected account and cluster. For each additional check, record the revision, time, environment, credential type, expected result and observed outcome. Record the operation that failed without expanding consent. Omit identifiers, credentials, manifests and raw logs.

## Volume browser · 13 December 2026

**Automated and synthetic checks only.** The engine tests below use a fake HTTPS API with a running application on ReadWriteOnce storage. Losing the status stream during scheduling and after readiness each produced one Job, no application writes or exec, no subsequent renewals and one foreground deletion with the original Job UID. The ready case observed a helper heartbeat and deadline extension. With the status feed still open, local and hosted web sessions requested deletion after acknowledgements stopped. The hosted session stayed active beyond its initial lease with acknowledgements every five seconds. A headless Chrome run against a synthetic fixture exercised menu confirmation, listing, preview and window close with pending cleanup. The pinned image watchdog exited after 45.31 seconds without renewals in Docker. With the SIGTERM trap, Docker stop took 1.04 seconds.

```sh
cargo test --locked -p kubecmdr-engine --test explorer volume_lifecycle
cargo test --locked -p kubecmdr-engine --test explorer web_volume_lease
```

**Unverified** on a live Mac window and on Kubernetes in all three modes. No authorized disposable test environment was supplied. Docker exit timing does not establish Kubernetes mount release or TTL removal.

### Disposable volume walkthrough

Use only a dedicated test namespace with [operator controls](../../README.md#volume-browser-requirements). Never drain a shared node or use production claims. Repeat using the [Mac app](../../README.md#build-the-mac-app), [local browser](local-web.md) and [hosted browser](hosted.md#volume-browser). Record UTC timestamps, revision, mode and outcomes without publishing identifiers or file data.

1. Prepare disposable filesystem claims, an application reporting a fixed fixture checksum and a separate observer with access to Jobs and Pods. Include a regular file larger than 1 MiB, a link and hidden files. Record application Pod UID, node, restart counts and checksum independently. Start watching Jobs and Pods before confirmation.
2. Check hosted denial before opt-in and for a namespace outside the list. In browsers block the pop-up once. Try cancelling confirmation. Expect zero Jobs. Then allow the window, confirm the PV, reopen from its PVC and verify one window and one Job.
3. Check ownership as described below. For active ReadWriteOnce compare the actual Pod node with the application node. Verify the claim source and mount flags and recursive status. Check hidden files, refresh, link metadata and truncated preview. Extend once and verify the deadline changes from 1800 to 3600 seconds. With patch denied the original deadline must stand.
4. Close the window and observe cleanup. Repeat with **End session** and with **Cancel** while scheduling. On a fresh session introduce an additional authorized disposable consumer on the same node. Verify ReadWriteOnce access stops and cleanup starts. A separate occupied ReadWriteOncePod claim must deny browsing before creation. Recheck the original application UID, restart counts and checksum after each case.
5. In each web mode, suspend the browser while keeping the backend and API server online. Verify that cleanup begins about 20 seconds after the last acknowledgement. Resume the browser and verify that the expired session cannot read or extend.
6. For a separate expiry test isolate only the dedicated client backend from the API after a confirmed renewal. Keep controllers, node and independent observer online. Prevent direct client deletion during observation. Record last renewal, container exit (about 45 seconds later), Job finish, TTL eligibility (finish plus 60 seconds), and actual Job and Pod removal separately. Check mount release independently with the storage operator. Repeat loss before scheduling to observe deadline cleanup if the helper cannot start. Restore connectivity and reconcile any remaining resources.

### Disposable released volume walkthrough

On desktop and local web, use a dedicated Released filesystem PV with Retain and known test data. Record its UID, policy and former claim reference. Cancel the confirmation and verify no writes. Reopen, confirm both checkboxes and verify a single PVC in the old namespace targeting the selected PV. Match its UID to the new PV reference before the Job starts. Preview the test file and end the session. Verify Job and Pod removal before PVC deletion, then confirm the same PV UID, Released phase and unchanged Retain policy. Expect the temporary claim reference to remain. Verify the PV annotations and table preserve the original claim name and namespace across two sessions with different temporary names. Check that hosted mode refuses this workflow.

Repeat with a disposable PV whose former namespace is absent. Verify **Claim namespace** and **Claim name** match the former claim reference. Confirm the dropdown preselects `default` if active, excludes terminating namespaces and allows choosing an isolated test namespace. Verify no writes before consent and confirm both the Job and PVC use only the selected namespace.

### Verify volume cleanup

For released volumes, also record the temporary PVC name and UID from a trusted watch or audit log. After helper removal, check that the PVC is gone and the original PV is Released with Retain. If cleanup stalls, have an operator verify the exact claim UID, temporary marker, PV identity, binding, Retain policy and absence of Pod consumers before considering UID-guarded PVC removal. Leave the claim intact if any check is uncertain.

Use a verified test context. Set `NS` to the claim namespace and `JOB` to the exact name reported for pending cleanup or observed during creation. An observer can use the following read-only checks with `jq`.

```sh
kubectl -n "$NS" get job "$JOB" -o json | jq '{uid:.metadata.uid,deadline:.spec.activeDeadlineSeconds,ttl:.spec.ttlSecondsAfterFinished,conditions:.status.conditions}'
kubectl -n "$NS" get pods -o json | jq --arg job "$JOB" '
  .items[] | select(any(.metadata.ownerReferences[]?;
    .controller and .kind=="Job" and .name==$job)) |
  {name:.metadata.name,uid:.metadata.uid,owner:.metadata.ownerReferences,
   grace:.spec.terminationGracePeriodSeconds,node:.spec.nodeName,source:[.spec.volumes[]|select(.name=="data").persistentVolumeClaim],
   mounts:.spec.containers[0].volumeMounts,actual:.status.containerStatuses[0].volumeMounts}'
```

Record the Job UID at creation from a trusted watch or audit record. Match it to both the named Job and the Pod controller owner UID. Record the Pod name and UID too. Verify the five-second Pod grace period, the intended claim, both `readOnly: true` flags at the source and `/volume` mount, and `recursiveReadOnly: Enabled` in the mount and actual status. After ending, look up each exact name in the same namespace and verify the original objects are gone. A permission or network error leaves cleanup unconfirmed. Stop on any UID mismatch or unknown ownership. If objects persist, ask the operator to investigate controllers and storage and use foreground deletion only with a verified Job UID precondition. Never delete by label or name alone, modify the binding or force detach.

## FluxCD manual checks

See [Trace a FluxCD failure](fluxcd.md) for expected states and read permissions.

Repeat in hosted web and desktop at 375 CSS pixels and at a desktop width such as 1280 pixels. Use sample data on a test connection with the following objects across two namespaces.

1. With Flux APIs absent, confirm Cluster and the compact resource selector omit FluxCD. Connect to the sample cluster and choose Cluster → FluxCD beside Info. At 375 px use the compact selector. Confirm both show all namespaces and a connection change resets the selection.
2. Start with a Ready GitRepository named `platform` at revision `main@abcd`, a Failed Kustomization named `checkout` and a Ready HelmRelease referencing the repository. Expect Ready 2 and Failed 1, the source open and the two inventories closed.
3. Tab to Expand checkout and press Enter. Expand Deployment `checkout-api` and ReplicaSet `checkout-api-74c9` to see Pod `checkout-api-74c9-r7k2p` in CrashLoopBackOff. Check wrapping, connectors, namespace and state without horizontal scrolling. Confirm the summary counts still match step 2.
4. Open the Pod name. Verify the UID, condition message and transition time, YAML, Events, Metrics and Logs. Press Escape and verify focus, scroll and expansion. Refresh while details are open with a same-name replacement in the sample data. Confirm the old panel closes and opening the replacement requires a new selection.
5. Expand the HelmRelease with a denied inventory resource and a successful sibling. Check the warning and sibling, then retry with an empty inventory. Compare with missing inventory and a remote cluster reference, which should show separate warnings. Simulate incomplete API discovery and check partial counts and the reconnect hint. Reconnect for fresh discovery.

## Cluster → Nodes

1. Compare **IP Address** and **Kube Version** with the first InternalIP and kubelet version in `kubectl get nodes -o wide`. Check that missing values show a dash.
2. Select each heading twice to verify both sort directions. Check that 10.0.0.2 precedes 10.0.0.10 in ascending order.
3. On a cluster with a cordoned node, verify **Schedulable** shows **No** even when the node is **Ready**. Compare active condition badges with `kubectl describe node <name>`. Verify cleared warnings disappear on the next watch update.
4. Select a node name to open details. Confirm **Cluster → Info** still shows CPU and memory metrics.

## Configuration and masked Secrets

Repeat on desktop, local web and hosted web with synthetic data. Use a disposable clipboard and a test namespace. Keep the sentinel values out of reports, screenshots and recorded traffic.

1. With only Secrets discoverable, verify that Info opens without a Secret list, watch or GET. Select **Configuration → Secrets** explicitly. Check type and key count, namespace filtering, name search and sorting. A custom Secret in another group should still open ordinary details.
2. Use unique markers in a multiline UTF-8 key, a binary key and an annotation. Check the sanitized snapshot, live change and replacement snapshot after an expired watch. Only identity, creation time, type and key names should reach the explorer. Check errors, logs, storage and caches for the markers and their encoded forms.
3. Select a row and check masked keys, resize, Escape and focus return. Expect no YAML, Events or generic object requests. Reveal one key and verify one fresh GET. Confirm web responses use no-store. Copy and compare the entire string including the final newline. Reveal the binary key and verify labeled base64 and immediate masking of the first key.
4. Repeat with a delayed GET. Hide or cancel, blur, hide the tab, switch rows, rotate the object, replace it under the same name, disconnect the stream, close or sign out. Verify late results stay hidden. Check automatic masking after 30 seconds and that the clipboard remains unchanged.
5. Deny GET while allowing list/watch. Check that the table remains usable and Reveal gives a safe error. Deny watch alone and check manual refresh. Deny list and verify the table cannot open a Secret. In hosted mode, check that a second session cannot reveal through the first connection.

On 2026-12-12, the synthetic hosted HTTPS check passed through the production handler. It verified a single binary key response, cross-user denial and no-store headers. Rust tests covered watch recovery, redaction and YAML denial. Component tests covered masking, key rotation, focus, clipboard behavior and stale replies. These checks used synthetic data. Live cluster and native window behavior remain unverified.

## Pod shell checks

On an authorized test cluster, repeat in the Mac app, Windows app and local browser. Use a multi-container Pod with an image that contains Bash and one that contains only `/bin/sh`. Include a waiting or terminated container, a shell-less image and a namespace where the connected identity is denied `pods/exec`.

1. In Pod details → **Containers**, start each running container and check the cluster, namespace, Pod and container in the dock header. Confirm the Bash and sh-only images both open interactive shells. Verify that a waiting or terminated container has a disabled action, and that denied exec and a missing shell give separate safe errors.
2. Launch two sessions for the same container and confirm the duplicate is numbered. Open **Logs** while a shell is running. Compare the computed monospace font sizes in Logs and the terminal at 11 px.
3. Resize the dock with its divider and arrow keys, then maximize, restore and collapse. While collapsed, change the namespace and resource. Restore the dock, check scrollback, and verify that the active terminal reports its new dimensions. With focus in the terminal, verify that Tab reaches the shell and Shift+Tab leaves it.
4. Exit one shell and check that its final output stays visible. Close each tab individually and check that the dock disappears after the last close. Open another session and switch clusters, then repeat with a browser reload.

On 2026-12-13, component and transport fixtures exercised launch gating, exact targets, duplicate tabs, dock resize and collapse, connection and owner cleanup, denied exec, missing `/bin/sh`, ordered output and shell exit. Headless Chrome under the production content security policy verified that two sessions opened, switching and collapsing preserved earlier output, the textarea received focus, and two closes removed the dock. A separate Chrome fixture measured both Logs and the terminal at 11 px and confirmed matching colors. The live Mac app, Windows app and local browser walkthroughs are pending. No authorized live test cluster was available.

A local HTTP/1.1 fixture in Chrome accepted two of five launch attempts. With a resource watch and Follow Logs open, the page completed five session checks and still delivered keyboard input and resize commands. The fixture used simulated shell output.

## FluxCD Kustomization and HelmRelease graphs

Run these checks in the packaged desktop WebView and hosted web build using the same synthetic host fixture. Repeat at desktop width and 375 px with a keyboard and a pointer.

1. Expand a tree path, scroll, and open **Graph** for `default/checkout`. Confirm the graph loads only on activation and the local layout worker runs under the production content security policy without external requests or violations.
   Choose **Expand** on a HelmRelease card. Verify its inventory opens in a box on the same canvas. Expand a Pod group within it, collapse the release, then open the same HelmRelease directly from the Flux tree. Verify a missing release inventory is distinguished from an empty one.
2. Check that the root stays Ready. Follow the Deployment through its ReplicaSet to the crashing Pod. Verify the Service selects both Pods and there is one external ConfigMap. Check isolated objects, search, filters, minimap, pan, zoom and Fit.
3. Open **Logs**, refresh graph health manually and wait for a 30-second refresh. Verify the same logs and viewport remain. Close Details and check focus returns to the card. Choose **Back** and verify expansion, scroll and focus on the original path. Remove that path and check focus falls back to the tree.
4. Test denied and missing targets, absent inventory, remote inventory, a confirmed empty inventory and an interrupted refresh. Verify partial results identify their origin and Retry works. Replace a selected Pod or root with the same name and a new UID. Check the replacement never opens automatically.
5. Generate 100 Deployments with one ReplicaSet and eight Pods each. Use Back during layout and confirm the worker stops promptly. Reopen, search, pan, fit and refresh statuses without restarting layout. Separately exceed the resolver edge limit and check the omission warning and Retry.
