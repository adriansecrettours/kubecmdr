import type { Resource } from "./host";
import { list } from "./podDetails";
import { record, text } from "./resourceValues";

// Read only typed references in the pod spec. A name in a literal value,
// annotation or file path is not a reference.
export function podReferences(spec: Resource, kind: "ConfigMap" | "Secret") {
  const names = new Set<string>();
  const secret = kind === "Secret";
  function add(value: unknown) {
    const name = text(value);
    if (name) names.add(name);
  }
  for (const field of ["containers", "initContainers", "ephemeralContainers"]) {
    for (const container of list(spec[field])) {
      for (const env of list(container.env)) {
        const source = record(env.valueFrom);
        add(record(secret ? source.secretKeyRef : source.configMapKeyRef).name);
      }
      for (const source of list(container.envFrom)) {
        add(record(secret ? source.secretRef : source.configMapRef).name);
      }
    }
  }
  if (secret) {
    for (const ref of list(spec.imagePullSecrets)) add(ref.name);
  }
  for (const volume of list(spec.volumes)) {
    for (const source of list(record(volume.projected).sources)) {
      add(record(secret ? source.secret : source.configMap).name);
    }
    if (!secret) {
      add(record(volume.configMap).name);
      continue;
    }
    add(record(volume.secret).secretName);
    add(record(volume.azureFile).secretName);
    add(record(record(volume.csi).nodePublishSecretRef).name);
    for (const driver of [
      "cephfs",
      "cinder",
      "flexVolume",
      "iscsi",
      "rbd",
      "scaleIO",
      "storageos",
    ]) {
      if (volume[driver]) add(record(record(volume[driver]).secretRef).name);
    }
  }
  return names;
}
