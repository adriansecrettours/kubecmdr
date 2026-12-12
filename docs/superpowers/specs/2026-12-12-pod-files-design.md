# Pod Details · Files

## Purpose and scope

Inspect the running container's view of configuration, mounted volumes and application files without typing commands. Add Files alongside Logs and Metrics in desktop, local web and hosted web. Start with Linux containers. No editor, uploads, downloads, terminal, background scans or debug containers.

## Approaches

- A shell script for every request simplifies formatting but excludes images without a shell.
- Direct utilities work without a shell but vary between images.
- **Selected together** — try direct utilities first and use a fixed remote shell fallback for missing capabilities. This costs more compatibility testing but covers more images. Keep the explicit total size action and explain missing permissions or tools.

## Interaction

```
Container [app ▾]    / › etc › nginx     [Show hidden] [Refresh]
▾ /                 │ nginx      1 folder · 1 file · 2 KiB in files
  ▾ etc             │ [Calculate total size]
    ▾ nginx         │ Name          Size     Modified
      ▸ conf.d      │ conf.d/       —        Dec 10
        nginx.conf  │ nginx.conf    2 KiB    Dec 12
```

- Reuse Logs' container selection pattern. Start at / with its summary. The chevron expands or collapses a branch without changing the preview. Selecting a folder name selects and expands it and shows its immediate entries on the right. Load each directory on demand. Breadcrumbs and table rows update selection and reveal the same path in the tree. Refresh invalidates stale listings, previews and totals.
- Show folders first, then files, sorted by name. Hide dotfiles initially. Counts and summed logical sizes of regular files reflect visible immediate entries only. Label partial results. Distinguish empty, hidden-only, loading and error states. Display links and special files as metadata only.
- Calculate total size runs once on demand for the selected folder. Label the result as recursive disk usage including hidden entries and nested mounts, without following symlinks. Allow cancellation. On timeout or partial failure show an explanation instead of a misleading total.
- File selection shows path, size and a scrollable, escaped text preview with line numbers and syntax highlighting where supported. Read at most 1 MiB plus one truncation probe byte. Mark truncated content. Show a binary or unsupported encoding message for NUL-containing or invalid UTF-8 data, accounting for a split final character. No automatic file reads on folder selection.

## Access and trust

This deliberately changes the original read-only Kubernetes boundary for Files alone. Kubernetes exec grants command execution. Even a fixed utility can run untrusted image code and file reads can reveal mounted Secrets and service account tokens. Keep the Secret API blocked. Path filtering cannot guarantee confidentiality or prevent races in a mutable container.

**Proposed defaults for approval** — Files stays visible. Require explicit enablement once per active connection, covering all Pods and containers accessible to that user on that connection, with a warning about these risks before any exec, enforced in Rust and cleared on disconnect or identity change. Hosted mode additionally requires an operator opt-in, off by default. Use only the current user's credentials. Never grant permissions or expand OAuth scopes automatically. Document the exception and required access in the relevant guides.

## Implementation constraints

- Add typed listing, preview and usage requests through the shared host protocol, engine and Rust cluster client with existing session isolation, cancellation and authorization checks. Keep general resource reads unchanged. Use Kubernetes exec directly over verified TLS, no local CLI or local shell. Never accept arbitrary commands, options, URLs or scripts. Disable stdin and TTY. Validate absolute paths and reject NUL and traversal components. Pass paths as individual arguments, including positional parameters to fixed fallback scripts. Never interpolate names into scripts.
- Validate the selected Pod identity and running container before and after each operation. Reject changed UID, container ID or restart count and discard stale responses. Exec cannot guarantee atomic identity checks. Cancel and clear on navigation away, connection or container change. Keep previews in memory only. Exclude paths, contents, raw stderr and exec URLs from app logs and persistent storage.
- Support common GNU and BusyBox utilities. Use unambiguous entry framing and metadata, including for whitespace, newlines and leading dashes. Never parse ambiguous human-formatted listings. Refuse unsupported names or formats explicitly. Check file types before preview. Bound all streams, concurrency and execution times. Proposed limits are 5,000 entries or 2 MiB per listing, 10 seconds for browsing and 30 seconds for usage. Cancel transport on limits without promising remote process termination.
- Distinguish exec access denied, container stopped, path denied, missing path, unsupported transport, timeout and missing tools. Only fall back for compatibility failures. If no shell is available, explain that when it blocks an operation. Keep working direct operations available. Scope errors to the affected pane with retry where useful.

## Verification and builder choices

Test tree and table synchronization, folder selection, hidden entries, refresh, explicit-only usage, preview limits, errors and stale selections with fixtures. Test Rust enforcement across all adapters, hostile filenames, malformed output, denied access, missing shell, partial listings, cancellation and Pod replacement. Exercise GNU, BusyBox and tool-free images in an authorized test environment when available. Verify other tabs issue no exec requests. The builder chooses transport library, exact utility invocations, highlighting implementation and responsive styling within these constraints.
