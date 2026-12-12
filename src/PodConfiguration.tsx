import type { Resource } from "./host";
import { Fields } from "./PodOverview";
import { record, text } from "./resourceValues";
import { list, podContainers } from "./podDetails";
function pick(source: unknown, keys: string[]) {
  const obj = record(source);
  return Object.fromEntries(
    keys.filter((k) => obj[k] != null).map((k) => [k, obj[k]]),
  );
}
function reference(value: unknown) {
  const ref = record(value);
  return {
    ...pick(ref, ["name", "secretName", "optional", "defaultMode"]),
    items: list(ref.items).map((i) => pick(i, ["key", "path", "mode"])),
  };
}
function downwardAPI(source: unknown) {
  return {
    ...pick(source, ["defaultMode"]),
    items: list(record(source).items).map((item) => ({
      ...pick(item, ["path", "mode"]),
      fieldRef: item.fieldRef
        ? pick(item.fieldRef, ["apiVersion", "fieldPath"])
        : undefined,
      resourceFieldRef: item.resourceFieldRef
        ? pick(item.resourceFieldRef, ["containerName", "resource", "divisor"])
        : undefined,
    })),
  };
}
function projection(source: Resource) {
  if (source.secret) return { secret: reference(source.secret) };
  if (source.configMap) return { configMap: reference(source.configMap) };
  if (source.serviceAccountToken)
    return {
      serviceAccountToken: pick(source.serviceAccountToken, [
        "audience",
        "expirationSeconds",
        "path",
      ]),
    };
  if (source.downwardAPI)
    return { downwardAPI: downwardAPI(source.downwardAPI) };
  if (source.clusterTrustBundle)
    return {
      clusterTrustBundle: pick(source.clusterTrustBundle, [
        "name",
        "signerName",
        "optional",
        "path",
      ]),
    };
  if (source.podCertificate)
    return {
      podCertificate: pick(source.podCertificate, [
        "signerName",
        "keyType",
        "maxExpirationSeconds",
        "credentialBundlePath",
        "keyPath",
        "certificateChainPath",
      ]),
    };
  return Object.keys(source);
}
function sourceFields(volume: Resource): [string, unknown][] {
  return Object.entries(volume)
    .filter(([k]) => k !== "name")
    .map(([key, value]) => {
      switch (key) {
        case "secret":
        case "configMap":
          return [key, reference(value)];
        case "projected":
          return [
            key,
            {
              defaultMode: record(value).defaultMode,
              sources: list(record(value).sources).map(projection),
            },
          ];
        case "csi": {
          const ref = record(value).nodePublishSecretRef;
          return [
            key,
            {
              ...pick(value, ["driver", "readOnly", "fsType"]),
              nodePublishSecretRef: ref ? pick(ref, ["name"]) : undefined,
            },
          ];
        }
        case "downwardAPI":
          return [key, downwardAPI(value)];
        case "emptyDir":
        case "persistentVolumeClaim":
        case "hostPath":
        case "nfs":
          return [key, value];
        default:
          return [
            key,
            JSON.parse(
              JSON.stringify(value, (k, v) =>
                /password|token|credential|privateKey|secret/i.test(k)
                  ? "[hidden]"
                  : v,
              ),
            ),
          ];
      }
    });
}
function Storage({ pod }: { pod: Resource }) {
  const consumers = new Map<string, [string, unknown][]>();
  for (const item of podContainers(pod)) {
    for (const mount of [
      ...list(item.spec.volumeMounts),
      ...list(item.spec.volumeDevices),
    ]) {
      const name = text(mount.name);
      const rows = consumers.get(name) ?? [];
      rows.push([item.name, mount]);
      consumers.set(name, rows);
    }
  }
  const volumes = list(record(pod.spec).volumes);
  if (!volumes.length) return <p>No volumes declared.</p>;
  return (
    <div className="pod-grid">
      {volumes.map((volume, i) => {
        const name = text(volume.name);
        return (
          <section key={i}>
            <h3>{name}</h3>
            <Fields rows={sourceFields(volume)} />
            <h3>Mounts and devices</h3>
            {consumers.has(name) ? (
              <Fields rows={consumers.get(name)!} />
            ) : (
              <small>Not mounted</small>
            )}
          </section>
        );
      })}
    </div>
  );
}
function ips(plural: unknown, single: unknown) {
  return (
    list(plural)
      .map((addr) => text(addr.ip))
      .filter(Boolean)
      .join(", ") || single
  );
}
export function PodConfiguration({
  pod,
  tab,
}: {
  pod: Resource;
  tab: "Networking" | "Storage" | "Scheduling";
}) {
  const spec = record(pod.spec),
    status = record(pod.status);
  if (tab === "Storage") return <Storage pod={pod} />;
  if (tab === "Networking")
    return (
      <div className="pod-grid">
        <section>
          <h3>Addresses</h3>
          <Fields
            rows={[
              ["Pod IPs", ips(status.podIPs, status.podIP)],
              ["Host IPs", ips(status.hostIPs, status.hostIP)],
              ["Host network", spec.hostNetwork ?? false],
              ["Hostname", spec.hostname],
              ["Subdomain", spec.subdomain],
              ["Host aliases", spec.hostAliases],
              ["DNS policy", spec.dnsPolicy],
              ["DNS configuration", spec.dnsConfig],
            ]}
          />
        </section>
        <section>
          <h3>Container ports</h3>
          <Fields
            rows={podContainers(pod).flatMap((c) =>
              list(c.spec.ports).map((port): [string, string] => [
                c.name,
                [
                  text(port.name),
                  String(port.containerPort ?? "—") +
                    "/" +
                    (text(port.protocol) || "TCP"),
                  port.hostPort
                    ? "on " + (text(port.hostIP) || "*") + ":" + port.hostPort
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · "),
              ]),
            )}
          />
        </section>
      </div>
    );
  const affinity = record(spec.affinity);
  const rules: [string, unknown][] = [];
  for (const [key, label] of [
    ["nodeAffinity", "Node affinity"],
    ["podAffinity", "Pod affinity"],
    ["podAntiAffinity", "Pod anti-affinity"],
  ]) {
    const a = record(affinity[key]);
    rules.push(
      ["Required · " + label, a.requiredDuringSchedulingIgnoredDuringExecution],
      [
        "Preferred · " + label,
        a.preferredDuringSchedulingIgnoredDuringExecution,
      ],
    );
  }
  return (
    <div className="pod-grid">
      <section>
        <h3>Placement</h3>
        <Fields
          rows={[
            ["Node", spec.nodeName],
            ["Scheduler", spec.schedulerName],
            ["Priority class", spec.priorityClassName],
            ["Priority", spec.priority],
            ["Preemption", spec.preemptionPolicy],
            ["Runtime class", spec.runtimeClassName],
            ["Node selector", spec.nodeSelector],
            ["Gates", spec.schedulingGates],
          ]}
        />
      </section>
      <section>
        <h3>Scheduling constraints</h3>
        <Fields
          rows={[
            ["Tolerations", spec.tolerations],
            ["Topology spread", spec.topologySpreadConstraints],
            ...rules,
          ]}
        />
      </section>
    </div>
  );
}
