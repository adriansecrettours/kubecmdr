# Smart grouping in the Kustomization graph

Reduce repeated cards and arrows while preserving individual health, ownership, and access to Details. This is a read-only display change confined to the Kustomization graph.

## Approaches

The user chose smart grouping because it removes repeated replicas while keeping distinct workloads visible. Grouping by kind would obscure independent workloads. A graph-wide compact toggle would require switching the entire view to inspect one branch.

## Proposed behavior

    Deployment api ─┬─ ReplicaSet api-v3 ── ▸ Pods × 3   2 ready · 1 failed
                    └─ ▸ Scaled-down ReplicaSets × 6

- Collapse two or more descendant Pods with the same direct controller UID and namespace. Keep separate rollout branches, StatefulSets, standalone resources and directly applied objects visible.
- Collapse two or more descendant ReplicaSets under the same Deployment when each explicitly requests zero replicas, reports zero current replicas and has no visible owned Pods. Leave uncertain cases separate. Never infer obsolescence from age, name or lack of ready Pods.
- Show counts and health breakdowns including failures and unknowns. Keep partial-data warnings visible. Counts reflect loaded members. Use a keyboard-accessible disclosure to expand in place and collapse again. Individual cards open Details as today.
- Combine arrows by visible endpoints and relation. Label subset links with how many members they touch. Restore exact links on expansion. Search and filters count individual objects. Jumping to a match reveals it.
- Preserve expansion across refreshes by owner UID and kind. Recompute membership when scale or ownership changes. Keep a selected member visible.

## Implementation and checks

Project the graph before layout, retaining original UIDs for details and search. Supply a typed eligibility flag from the cluster graph builder since ready counts alone cannot establish current scale. Leave card styling and layout spacing to implementation. Verify mixed health, active rollouts, missing data, subset links, keyboard disclosure, search, details and refresh with focused tests.
