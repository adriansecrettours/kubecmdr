import { fluxNode } from "./fixtureHost.test-support";
import type { RouteSnapshot } from "./host";
export function routeFixture(): RouteSnapshot {
  return {
    matchLimit: 64000,
    truncated: false,
    issues: [],
    sources: [
      {
        kind: "HTTPRoute",
        resource: "http",
        row: { ...fluxNode("orders").row, namespace: "shop" },
        addresses: [],
        parents: ["edge-1", "edge-2"].map((namespace) => ({
          kind: "Gateway",
          namespace,
          name: "public",
          port: 443,
          section: "web",
          status: "Accepted",
          gatewayKnown: true,
          listenersPartial: false,
          listeners: ["api.example.com", "app.example.com"].map((host) => ({
            host,
            description: "web · HTTPS 443",
          })),
          evidence: ["controller · Accepted=True"],
        })),
        rules: [
          {
            hosts: ["api.example.com", "app.example.com"],
            matches: ["/orders", "/[.*"].map((path) => ({
              path,
              mode: "Exact",
              method: "POST",
              conditions: ["Header token (Exact, value hidden)"],
            })),
            filters: [],
            backends: ["orders", "orders-canary", "preview"].map((name, i) => ({
              serviceName: name,
              label: name + ":8080",
              namespace: "shop",
              weight: [90, 10, 0][i],
              filters: [],
            })),
          },
        ],
      },
    ],
  };
}
