# Cluster → Nodes

Show internal IP, kubelet version, cordon state and health at a glance. Keep clickable Name and Age. Replace Status with Conditions. Keep all columns sortable, live updates and details intact. Leave Cluster → Info unchanged.

## Approaches

The approved approach extends the existing list using watched Node objects. A separate detail fetch would increase API traffic and could show stale data. Expanding the metrics dashboard would duplicate the list outside the requested scope.

## Display

Use green Yes and amber No for schedulability. Show Ready in green, NotReady in red and Unknown in grey, plus amber badges for active warnings. Use an em dash for missing values. Follow Kubernetes defaults for an omitted unschedulable flag. The implementation can choose sorting helpers and layout details.
