# Routes by hostname

The approved Routes table has one row per declared hostname. The URL column shows the hostname once. Matchers lists method, path or RPC, match mode and destination for each rule match. Selecting a matcher shows its source, conditions and all parent statuses. Remove the view switch.

## Approaches

The user chose hostname grouping so all paths can be scanned together. Grouping by hostname and path repeats the hostname. Grouping by gateway repeats shared rules.

Keep the existing snapshot, search, namespace controls and inspection flow. Group filtered matches in React and batch by hostname. Preserve distinct source rules even when their paths coincide.
