# Network → Routes

Agreed direction, 12 December 2026. The user chose standard APIs, configuration and controller status without probes, and the interactive table with optional Gateway → Host grouping. The behavior and engineering details below are proposals for review.

## Purpose

Find which visible rules match a host, HTTP path or gRPC method and where they direct traffic across namespaces. Keep broken rules discoverable. Show configuration and controller evidence without claiming successful requests, computing a winning rule, enumerating concrete URLs under prefixes, or inspecting proxy internals. No traffic to application endpoints, writes, vendor-specific resources, service health checks or TCP/UDP routing.

## Approaches

A table alone makes cluster-wide searches simple but obscures which hosts share a gateway. A tree alone clarifies ownership but requires expansion to compare matches. The user chose both views over the same data, accepting extra navigation controls to retain both workflows. Standard discovery covers multiple controllers with one parser per resource kind. Vendor adapters can wait until there is a specific need.

## Interaction

Add Routes under Network alongside existing resources. Default to Table. Show match count, existing namespace picker, search, Table and Gateway → Host controls, and Refresh. Columns follow the mockup in order — Host, Path / RPC, Match, Backend / Action, Namespace, Gateway / Class, Status. Keep conditions visible in summary form, for example POST · Exact · +1 condition. Use text alongside status colors. Sort initially by host, path, namespace and source identity, then rule and match order.

Search case-insensitive substrings across host, path or RPC, backend, source, namespace and gateway or class. Scope by source namespace. Filter before counting and grouping. Group by namespaced Gateway or distinctly labeled IngressClass, then host, with counts and collapsible headings. Separate unclassified Ingresses and unattached or unsupported parents. Preserve filters and selected match across modes. Start groups expanded, reveal filtered matches, clear hidden selections. Row click or Enter opens inline details with source kind/name, parent and listener constraints, all conditions, redirects, rewrites, filters, weighted destinations and status reasons. Allow closing and opening the existing source inspector. Keep controls keyboard accessible and allow horizontal scrolling on narrow screens.

## Inventory rules

Use discovered namespaced networking.k8s.io Ingress and gateway.networking.k8s.io Gateway, HTTPRoute and GRPCRoute in the connection catalog's preferred served versions. Gateway supplies context only. Omit absent APIs. Show Routes when any rule kind is available. If discovery is incomplete, expose the limitation even if no rules can be listed. Distinguish no supported APIs, no rules, no search results and unavailable data.

- Ingress produces a row per rule path. Preserve Exact, Prefix and ImplementationSpecific, including unspecified values. Use Any host for omitted hosts. Show defaultBackend separately as fallback. Prefer ingressClassName, then the legacy class annotation, then Unclassified. Preserve named ports and resource backends.
- For HTTPRoute and GRPCRoute expand each rule's alternative matches by declared host and parent. Keep AND conditions together, including method, headers and query parameters. Missing HTTP matches or paths mean Prefix /, missing gRPC method constraints mean any RPC. Present service and method as /service/method with explicit wildcard labels for unconstrained parts. Preserve regex and exact types. Never treat user patterns as executable search expressions.
- Keep one row per combination even when there are multiple backends. Show first destination and remaining count, retaining namespace, port, explicit zero weights and omitted weights in details. Represent redirects, filter-only rules, mirrors, unsupported filters and missing destinations explicitly. Show header names but redact header values in the inventory and details. Render cluster strings as text.
- Use declared host patterns in the Host column. For omitted route hosts show Listener-defined. Details show candidate listeners constrained by parent section/port and protocol, their hostnames and intersections with the declared pattern, including wildcard restrictions and no overlap. If unavailable, mark listener information unknown. Never infer attachment from an intersection. See [Gateway API hostname rules](https://gateway-api.sigs.k8s.io/docs/concepts/hostnames/).
- Normalize each parent by group, kind, namespace, name, section and port, applying API defaults. Preserve explicit non-Gateway parents as unsupported and missing parents as unattached. Stable identity includes source kind, UID, rule, match, hostname and parent indexes. Clear stale details on refresh if the rule changes.

## Status

Label the evidence as parent status in the UI. Match status.parents to the normalized reference and show controller names in details. Ignore stale generations for the summary. Current Accepted=False means Rejected. Otherwise ResolvedRefs=False means Unresolved. Accepted=True means Accepted with reference status shown separately, including Unknown when missing. Conflicting controllers show Mixed with individual reasons. Missing or indeterminate evidence stays Unknown. Show Gateway programming conditions separately when available. Ingress stays Unknown for acceptance, with published addresses in details. No parent condition establishes that every match works.

## Implementation proposal

Follow the Flux snapshot pattern in the Rust cluster layer, core feed and payload, engine subscriptions and TypeScript host types. Use the same read-only projection in desktop and browser modes. Parse once in Rust and send compact source, rule and parent records with indexed matches. Avoid copying full objects or multiplying large filter arrays. Derive rows and groups locally. Reuse connection ownership, policy checks, pagination, cancellation and generation checks. Fetch on entry, namespace change and manual refresh. Cancel on exit. Ignore obsolete results.

Use existing namespace list rules for sources. For referenced Gateways outside scope use policy-checked namespaced reads by name, deduplicated and bounded. No extra reads of Secrets, Services, GatewayClasses or vendor APIs. Apply Flux concurrency, timeout and object limits and cap expanded matches at 64,000. Mark truncation explicitly. Surface partial data by kind and namespace for access denial, failed discovery, malformed results, timeouts and limits. Retain readable rows when related data is unavailable. Never present an incomplete snapshot as an empty successful list.

## Acceptance

Use fixtures for Ingress-only, Gateway-only and mixed installations, duplicate names across namespaces, cross-namespace parents, wildcard listeners, multiple parents with distinct conditions, default paths, gRPC, redirects, weights, stale conditions, denied reads and truncated results. Verify the two modes yield identical filtered matches. Test keyboard interaction, selection, refresh, connection changes, no outbound application requests and desktop/browser protocol parity. Confirm existing resource lists remain accessible. Leave component structure, internal indexing and visual spacing to the implementer.
