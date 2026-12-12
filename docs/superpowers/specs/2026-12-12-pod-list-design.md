# Pod list health and live usage

Operators should be able to identify a failing container, inspect current pod usage and see the pod's ports and immediate controller without opening details. Only the Pods table changes. Keep the existing watch, filters, selection and details available even when metrics fail.

## Approaches

The user chose batch fetching for live usage. A scoped Metrics API list requires list permission but avoids a request per pod. Reusing the individual pod detail fetch would work with get permission alone but also performs identity checks per pod, multiplying traffic. Keep that path for details. Exclude requests, limits and history from the list.

## Proposed table

Name | Namespace | Containers | Status | Restarts | CPU | Memory | Ports | Controlled by | Age
--- | --- | --- | --- | --- | --- | --- | --- | --- | ---
api-7d8f-x2 | prod | ✓ × | CrashLoopBackOff | 3 | 42m | 128 Mi | 8080/TCP | ReplicaSet/api-7d8f | 2h

- Replace Ready with one compact indicator per declared app container in spec order, matched by name. Group init and ephemeral containers separately within the cell when present. Preserve the existing readiness sort for app containers.
- Use green checks for ready, amber hollow circles for running but unready, amber clocks for waiting, red crosses for failure or backoff, blue double checks for successful completion and gray question marks for unknown. Show name, role, state, reason and restart count on hover or keyboard focus. Provide equivalent accessible text.
- Show unique declared container port/protocol pairs and the controlling owner reference as Kind/name. Use an em dash for missing values. Keep rows compact and allow horizontal scrolling. Sort usage numerically with unknown values last, and ports and controller by displayed text.

## Data and verification

Project container state, ports and owner from watched pods in the shared model. Fetch live usage immediately and every 15 seconds while Pods is active, with one list per permitted scope per cycle plus pagination. Respect namespace restrictions, avoid overlapping polls, cancel obsolete work and discard late results after scope or cluster changes. Use namespace and name, verify UID when present and reject samples predating the current pod. Sum container usage in millicores and MiB. Show an em dash for unavailable or incomplete measurements and preserve real zeros. Never substitute resource requests or limits.

Test mixed container states, missing statuses, duplicate ports, owner selection, numeric sorting, scoped request counts, pod replacement, permission failures and cancellation. Verify keyboard details and unchanged Ready columns on other resources. Leave transport wiring and exact icon styling to implementation.
