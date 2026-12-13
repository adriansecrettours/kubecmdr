# Find the rule for a request

Open **Network → Routes** to inspect HTTP and gRPC rules declared in Kubernetes. The view works with Envoy Gateway and other controllers that use HTTPRoute, GRPCRoute or Ingress. A Gateway supplies listener information. A Gateway by itself contributes no paths.

## Trace a request to its destination

Suppose you want to find where `POST https://api.example.com/orders` goes.

1. Choose **All namespaces** or the namespace containing the route. The Gateway and backend can live elsewhere.
2. Enter `api.example.com` in **Search routes**. The **URL** column groups matchers under the declared hostname. Search compares literal text within individual fields, so use the hostname or path separately.
3. Under **Matchers**, select the entry for `POST /orders` or focus it and press Enter. Check the match type, method, headers and query parameters. A rule with no method restriction can also apply. Header values are hidden here.
4. Read the backend names, namespaces, ports and weights. Check for redirects, rewrites and mirrors. A redirect can have no backend. A backend with weight zero is different from one with the default weight.
5. Check each parent separately. A shared matcher appears once, even when two Gateways report different results. Choose **Open source** to inspect the declaring resource.

The inventory shows configured candidates. It does not choose a winning rule, check backend health or send traffic to the application.

## Compare backend usage

**CPU** and **Memory** sum usage across the running pods selected by each hostname’s backend Services. Search narrows the rules included. A pod reached by two paths or Services counts once per hostname. Two hostnames can share a pod, so adding their totals can count it twice.

Redirects, zero-weight backends and non-Service destinations contribute no usage. Positive weights do not scale pod usage. The readings describe the whole pod, including work for other hosts. See [CPU and memory scales](../../README.md#compare-cpu-and-memory).

## When a hostname or path is missing

Search for a shorter fragment or clear the search. Searching for an entire request path does not evaluate routing rules. For example, search for `/orders` to find a prefix that could handle `/orders/42`. Search for `example.com` to include a declared wildcard such as `*.example.com`.

| Label | What to check |
| --- | --- |
| **Any host** | The Ingress rule has no host constraint, or this is its default backend. |
| **Fallback** | The Ingress declares a default backend. This is separate from a path rule for `/`. |
| **Listener-defined** | The route omits hostnames. Expand the matcher to see the referenced Gateway’s listener constraints. |
| **No overlap** | The declared host and the candidate listener hostname do not intersect. Check the parent’s section and port. |

For gRPC, search by service or method. A matcher like `/shop.Cart/Get` identifies the service and method. An asterisk marks an unconstrained part.

## Interpret controller status

| Status | Meaning |
| --- | --- |
| **Accepted** | The controller reports acceptance for this parent. Check reference resolution and Gateway programming separately. |
| **Rejected** | The controller reports that this parent did not accept the route. Look for its reason in the expanded matcher. |
| **Unresolved** | The controller reports unresolved references. Inspect the referenced objects and namespaces. |
| **Mixed** | Current controller reports for the same parent disagree. Compare the individual reports. |
| **Unknown** | There is no conclusive current acceptance report. Ingress always shows Unknown, even with a published address. |

A stale condition describes an earlier generation and does not determine the current summary. Even an accepted parent cannot confirm that a particular request will succeed.

## Check coverage and refresh

**Refresh** reads a new snapshot. Search includes all loaded matches, including hostnames beyond the first 250. **Show more** displays another 250 hostnames without querying Kubernetes.

- **No matching routes** means the current search filtered out every loaded matcher.
- **No routing rules found** means the completed reads returned no rules in scope.
- **Routes unavailable** means the snapshot is incomplete and contains no displayable rules.
- **Partial inventory** means some results or listener details may be missing. Check the reported kind and namespace. Narrow the scope if a limit was reached. The inventory budget includes parent attachments, so the 64,000 match limit can be reached with fewer visible matchers.

The Kubernetes identity needs list access for the routing resources in scope. Selecting one to eight namespaces uses scoped lists. Larger selections and **All namespaces** use cluster-wide lists. Referenced Gateways outside the selection may require get access. If discovery failed, reconnect to retry it.
