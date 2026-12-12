# Compact Services list

Show how each Kubernetes Service is exposed directly in the list so users can compare addresses and ports without opening individual resources.

## Approaches

The user chose A, a compact table with service type in Status and three new network columns. It keeps common connection information together. Option B adds selectors, target ports and a separate readiness indicator, which would take more horizontal space. Those additions and changes to the details panel are out of scope.

## Table

| Name | Namespace | Status | Cluster IP | External IP | Ports | Age |
| --- | --- | --- | --- | --- | --- | --- |
| api | prod | ClusterIP | 10.96.0.12 | — | 8080/TCP | 5d |
| nginx | prod | LoadBalancer | 10.96.0.23 | Pending | 80, 443/TCP | 12d |
| redis | dev | NodePort | 10.96.0.34 | — | 6379:30679/TCP | 2d |

- Status always shows the Service type, defaulting to ClusterIP. Sorting by Status follows the displayed type.
- Cluster IP lists clusterIPs with clusterIP as fallback. Preserve None for headless Services.
- External IP shows configured external IPs and assigned load balancer IPs or hostnames, removing duplicates. Show Pending for a LoadBalancer awaiting ingress, alongside any configured external IPs. Show the DNS target for ExternalName.
- Ports shows service ports with optional node ports and protocol, defaulting to TCP. Group ports sharing a protocol. Use an em dash for missing values.

## Implementation and checks

Use the existing Rust row model and React explorer with data from the current Service watch. No extra requests or permissions. Keep the new columns display-only and preserve existing search, sorting controls, selection and other resource tables. Leave field representation and cell styling to implementation.

Test the example rows, pending-to-assigned updates, hostnames, multiple addresses, headless and ExternalName Services, mixed protocols and missing fields. Verify column order and Status sorting.
