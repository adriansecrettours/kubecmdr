# Interactive Pod shells

## Intent and choices

Inspect a running container from kubecmdr and keep the shell available while browsing other resources. The user chose desktop and local browser, approved the bottom panel mockup and requested the Logs font size. Hosted browser access, local OS terminals, saved sessions, command history on disk and creating debug containers are outside this release.

## Approaches

The selected resizable, tabbed bottom panel keeps multiple shells visible across navigation. A Pod details tab would compete with Logs and tie the shell to the selected Pod. A separate window gives more space but complicates focus and session cleanup.

I propose one Rust session implementation using Kubernetes exec with a TTY. This keeps the current cluster identity and works without local kubectl. A local subprocess would require another installation and a way to reproduce the app's credentials.

## Interaction

- In Pod details → Containers, show **Start Pod Shell** beside each running container, including running sidecars, init and ephemeral containers. Disable it for other states with an explanation. Keep row expansion separate. One click opens and focuses a new tab for exactly that container. Allow duplicate targets with numbered tabs.
- Dock across the bottom below the explorer. Start near 35% height. Drag the divider or use its arrow keys, maximize and restore, or collapse to the tab strip with a session count. Hide the panel after the last tab closes. Keep the inspector usable at smaller heights.
- Label tabs with Pod and container. Show cluster, namespace, Pod, container and shell above the active terminal. Use the Logs 11px monospace font and dark palette. Match the size through a shared style value. Keep each terminal's scrollback in memory across tab changes, collapse, resource and namespace changes.
- Support typing, paste, selection, copy, control keys, interactive programs and terminal resize. Keep keyboard shortcuts scoped to the focused terminal. Closing a tab ends that session even during startup. Switching or disconnecting clusters, ending the owning session or closing the app clears all its shells. Reloading the browser ends its shells.

## Proposed session behavior

The following are design recommendations for review.

- Use xterm.js with fit support. Measure the active terminal after layout changes and send columns and rows. Keep hidden terminals alive with bounded scrollback. Treat remote output as terminal data. Disable remote clipboard access and automatic link actions. Never record input or output in application logs or storage.
- Enable kube-client WebSocket support. Use the existing authenticated cluster client and transport policy. Re-read the Pod by namespace and name, verify UID, running container and connection before opening exec. Reject stale targets. Kubernetes authorizes exec. Start /bin/sh with an interactive Bash preference when available, falling back to sh. Use a fixed remote startup command and pass the container name separately. Never interpolate user input into startup.
- Bind each opaque shell ID to the engine owner and connection independent of view generation after startup. Start via a dedicated subscription, send ready, ordered output bytes, then exit or sanitized failure. Send input bytes, resize and close via owner-checked commands. Reuse Tauri channels and local authenticated streaming POST plus command POST. Serialize input, coalesce resizes and bound buffering. Cancel on stream drop or stalled transport. Reject hosted requests at the server boundary, including directly submitted commands and subscriptions.
- Show connecting, permission denied, unavailable shell, missing or replaced container, disconnected and exited states in the affected tab. Preserve final output until closed. Disable input after exit. Never silently retry or retarget. A new session requires a fresh user action. Drop streams, tasks and session registrations on every exit path.

Use a single subscription attempt per shell. Bypass automatic watch resubscription in the browser. Preserve the opening generation for frame validation even as the explorer changes views.

## Verification and builder decisions

Test exact container targeting, stale UIDs, permission failures, shell fallback, ordered input/output, resizing, cancellation races, owner isolation, hosted rejection and disconnect cleanup. Exercise multiple tabs, collapse, keyboard focus, 11px rendering and navigation in the UI. Smoke test both supported hosts with a multi-container Pod when available. Verify logs still work alongside shells.

The builder chooses package versions, wire encoding, queue limits, precise panel constraints and test fixtures within these boundaries.

## Implementation notes

The local browser limits each page to two active or connecting shells to leave HTTP/1.1 connections available for commands, logs and session checks. The desktop uses IPC and has no corresponding limit. Shift+Tab leaves the terminal, so remote applications do not receive reverse Tab. The terminal and Logs share 11px text. See the [usage guide](../../../README.md#pod-shells) and [verification record](../../guides/acceptance.md#pod-shell-checks).
