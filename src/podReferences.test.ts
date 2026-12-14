import { expect, test } from "vitest";
import { podReferences } from "./podReferences";

test.each(["containers", "initContainers", "ephemeralContainers"])(
  "reads only typed environment references from %s",
  (field) => {
    const spec = {
      [field]: [
        {
          env: [
            { name: "LITERAL", value: "ignored" },
            {
              valueFrom: { configMapKeyRef: { name: "settings", key: "port" } },
            },
            {
              valueFrom: { secretKeyRef: { name: "credentials", key: "user" } },
            },
          ],
          envFrom: [
            { configMapRef: { name: "defaults" } },
            { secretRef: { name: "keys", optional: true } },
          ],
        },
      ],
    };
    expect(podReferences(spec, "ConfigMap")).toEqual(
      new Set(["settings", "defaults"]),
    );
    expect(podReferences(spec, "Secret")).toEqual(
      new Set(["credentials", "keys"]),
    );
  },
);

test("keeps projected and direct volumes separate by kind and deduplicates pull and storage secrets", () => {
  const spec = {
    imagePullSecrets: [{ name: "pull" }, { name: "pull" }],
    volumes: [
      { configMap: { name: "settings" } },
      { secret: { secretName: "tls" } },
      {
        projected: {
          sources: [
            { configMap: { name: "extra" } },
            { secret: { name: "cert" } },
            { secret: { name: "tls" } },
            { serviceAccountToken: { path: "token" } },
          ],
        },
      },
      { csi: { nodePublishSecretRef: { name: "driver" } } },
      { azureFile: { secretName: "cloud" } },
      { iscsi: { secretRef: { name: "storage" } } },
      { persistentVolumeClaim: { claimName: "ignored" } },
    ],
  };
  expect(podReferences(spec, "ConfigMap")).toEqual(
    new Set(["settings", "extra"]),
  );
  expect(podReferences(spec, "Secret")).toEqual(
    new Set(["pull", "tls", "cert", "driver", "cloud", "storage"]),
  );
});
