import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, test, expect } from "vitest";
import { PodConfiguration } from "./PodConfiguration";
afterEach(cleanup);
test("shows dual stack and host bindings", () => {
  render(
    <PodConfiguration
      tab="Networking"
      pod={{
        status: { podIPs: [{ ip: "10.1.1.1" }, { ip: "fd00::18" }] },
        spec: {
          containers: [
            { name: "api", ports: [{ containerPort: 80, hostPort: 8080 }] },
          ],
        },
      }}
    />,
  );
  expect(screen.getByText(/fd00::18/)).toBeVisible();
  expect(screen.getByText(/8080/)).toBeVisible();
});
test("joins volumes by name", () => {
  render(
    <PodConfiguration
      tab="Storage"
      pod={{
        spec: {
          volumes: [
            { name: "unknown", futureDriver: { mode: "rw" } },
            {
              name: "shared",
              projected: {
                sources: [{ secret: { name: "ref", token: "token-content" } }],
              },
            },
          ],
          containers: [
            {
              name: "api",
              volumeMounts: [{ name: "shared", mountPath: "/data" }],
            },
          ],
          initContainers: [
            {
              name: "init",
              volumeDevices: [{ name: "shared", devicePath: "/dev/test" }],
            },
          ],
        },
      }}
    />,
  );
  expect(screen.getByText(/futureDriver/)).toBeVisible();
  expect(screen.getByText(/ref/)).toBeVisible();
  expect(document.body.textContent).not.toContain("token-content");
  expect(screen.getByText(/\/data/)).toBeVisible();
  expect(screen.getByText(/\/dev\/test/)).toBeVisible();
});
test("separates hard and soft placement", () => {
  render(
    <PodConfiguration
      tab="Scheduling"
      pod={{
        spec: {
          affinity: {
            nodeAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [],
              },
              preferredDuringSchedulingIgnoredDuringExecution: [{ weight: 1 }],
            },
          },
          tolerations: [{ tolerationSeconds: 0 }],
        },
      }}
    />,
  );
  expect(screen.getByText(/Required/)).toBeVisible();
  expect(screen.getByText(/Preferred/)).toBeVisible();
  expect(screen.getByText(/"tolerationSeconds": 0/)).toBeVisible();
});
test("limits projections and CSI references to public configuration", () => {
  const volumes = [
    {
      name: "identity",
      projected: {
        sources: [
          {
            podCertificate: { keyPath: "key.pem", privateKey: "sensitive-pem" },
          },
          {
            clusterTrustBundle: { path: "roots.pem", token: "sensitive-token" },
          },
          {
            downwardAPI: {
              items: [
                {
                  path: "namespace",
                  fieldRef: {
                    fieldPath: "metadata.namespace",
                    credential: "sensitive-field",
                  },
                },
              ],
            },
          },
        ],
      },
    },
    {
      name: "driver",
      csi: {
        driver: "storage.local",
        nodePublishSecretRef: {
          name: "volume-auth",
          password: "sensitive-password",
        },
      },
    },
  ];
  render(<PodConfiguration tab="Storage" pod={{ spec: { volumes } }} />);
  for (const value of [
    "key.pem",
    "roots.pem",
    "metadata.namespace",
    "volume-auth",
  ])
    expect(document.body.textContent).toContain(value);
  expect(document.body.textContent).not.toContain("sensitive-");
});
