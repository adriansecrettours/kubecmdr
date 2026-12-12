# Deployment restart

Operators can trigger a rollout from a Deployment row in desktop, local web and hosted web using the current Kubernetes identity. Other resources stay unchanged.

## Approaches

The approved approach uses a dedicated restart operation, limiting writes to the pod template restart annotation and avoiding a dependency on general YAML editing. Immediate restart saves a click but risks an accidental rollout. The chosen confirmation shows cluster, namespace and name.

## Behavior

Open the three-dot Actions menu without selecting the row. Check patch permission for that Deployment on opening. Disable Restart and explain denial or an unavailable check. Require explicit confirmation, prevent duplicate submissions, report acceptance or failure and keep live updates. Kubernetes enforces authorization on the write. Keep the menu extensible without adding other actions, bulk operations or new privileges. The implementation chooses transport details and guards against stale targets.
