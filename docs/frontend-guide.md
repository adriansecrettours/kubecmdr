# Build and test a resource view

Start with [setup](../CONTRIBUTING.md) and the [request trace](../ARCHITECTURE.md). Keep React function components typed with explicit props. Use type-only imports for [host contracts](../src/host.ts). Narrow discriminated replies before rendering and keep transport details in the adapters.

## Example change

To add a Configuration column, trace the discovered kind through [configuration.rs](../crates/model/src/configuration.rs), `Row.configuration.cells` and [Explorer](../src/Explorer.tsx). Preserve the distinction between absent data and zero. Keep sensitive values out of the model. Reuse [Metadata](../src/Metadata.tsx) for expandable metadata and [ResizeHandle](../src/ResizeHandle.tsx) inside the existing panel sizing context.

```tsx
<ResizeHandle panel="details" />
<button type="button" onClick={refresh} aria-label="Refresh resources">
  <RefreshCw aria-hidden="true" />
</button>
```

Use [shared styles](design-system.md) for layout and controls. Scope feature rules to the component as in [PodFiles.css](../src/PodFiles.css). Check focus order, accessible names, Escape handling, resizing, loading and failures at desktop and narrow browser widths.

## Display timestamps

Use [formatTimestamp](../src/timestamp.ts) for local timestamps. Pass an ISO timestamp or epoch milliseconds. Convert Unix seconds to milliseconds first. Keep the original value for sorting and calculations. In table cells, wrap the formatted text in a `<time>` element with an ISO `dateTime` so the shared table style keeps it on one line. Preserve raw payloads and relative durations.

## Host lifecycle

For a single operation use `request(host, command, expectedType)` from [transport](../src/transport.ts). For a view follow [useRows](../src/useRows.ts). Keep view and query references stable. Use one AbortController per subscription effect, iterate payloads serially and abort on cleanup. Check cancellation after awaits. Treat late projections and stale generations as obsolete. Leave web retries to [stream.ts](../src/stream.ts). Keep native cancellation and browser session expiry covered separately.

## Verification

Keep [development-only dependencies](open-source-policy.md#record-a-license-decision) in tooling and tests. The production builds reject these imports even if the package is marked as a development dependency. Check both `npm run build:web` and `npm run build:desktop` when changing dependencies.

Use synthetic [fixtures](../fixtures) and [fixtureHost](../src/fixtureHost.test-support.ts). Exercise named controls with Testing Library and Vitest, including stale data, denial and cleanup. Follow [SecretDetails tests](../src/SecretDetails.test.tsx) for timed disclosure. Never attach real cluster data.

```sh
npm run typecheck
cargo test --locked -p kubecmdr-model --test parity
npm run build:desktop
npm run build:web
npm test -- --run src/stream.test.ts src/SecretDetails.test.tsx src/desktop.test.ts
npm test -- --run
```

Install the [WASM tools](../README.md#build-the-browser-ui) before building web or running the full suite. Check the same interaction in Tauri and browser sessions with synthetic data. Report untested modes and include sanitized UI evidence.
