import type { FluxGraphSnapshot, GraphNode, GraphEdge, Kind } from "./host";
import { edgeId } from "./kustomizationLayout";
import { statusTone } from "./StatusBadge";

export type ResourceGroup = {
  id: string;
  summary: string;
  label: string;
  items: GraphNode[];
  expanded: boolean;
};

export function groupGraph(
  source: FluxGraphSnapshot,
  expanded: Set<string>,
  selected?: string,
  kinds: Kind[] = [],
) {
  const names = new Map(kinds.map((k) => [k.id, k.kind]));
  const kind = (entry: GraphNode) =>
    names.get(entry.node.resource) ?? entry.node.resource;
  const nodes = new Map(source.nodes.map((n) => [n.node.row.uid, n]));
  const parents = new Map<string, string>();
  const controllers = new Set<string>();
  for (const { from, to, relation } of source.edges) {
    if (relation !== "owner") continue;
    parents.set(to, from);
    controllers.add(from);
  }
  const groups = new Map<string, ResourceGroup>();
  const members = new Map<string, ResourceGroup>();
  for (const item of source.nodes) {
    const { uid, namespace } = item.node.row;
    const owner = parents.get(uid);
    const parent = owner && nodes.get(owner);
    if (
      !owner ||
      !parent ||
      item.scope !== "descendant" ||
      !namespace ||
      namespace !== parent.node.row.namespace
    )
      continue;
    const type = kind(item);
    if (
      type !== "Pod" &&
      !(
        type === "ReplicaSet" &&
        item.scaledDown &&
        kind(parent) === "Deployment" &&
        !controllers.has(uid)
      )
    )
      continue;
    const id = ":group/" + owner + "/" + type;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        summary: "",
        label: type === "Pod" ? "Pods" : "Scaled-down ReplicaSets",
        items: [],
        expanded: expanded.has(id),
      };
      groups.set(id, group);
    }
    group.items.push(item);
    if (uid === selected) group.expanded = true;
  }
  const visible = new Map(nodes);
  const containers = new Map<string, string>();
  const hidden = new Map<string, string>();
  for (const [id, group] of groups) {
    if (group.items.length < 2) {
      groups.delete(id);
      continue;
    }
    for (const item of group.items) {
      const uid = item.node.row.uid;
      members.set(uid, group);
      if (group.expanded) containers.set(uid, id);
      else {
        visible.delete(uid);
        hidden.set(uid, id);
      }
    }
    if (group.expanded) continue;
    const tones = { bad: 0, warning: 0, unknown: 0, good: 0 };
    for (const item of group.items) tones[statusTone(item.node.row.status)]++;
    const status = tones.bad
      ? "Failed"
      : tones.warning
        ? "Pending"
        : tones.unknown
          ? "Unknown"
          : "Ready";
    group.summary = [
      tones.bad && tones.bad + " failed",
      tones.warning && tones.warning + " pending",
      tones.unknown && tones.unknown + " unknown",
      tones.good && tones.good + " healthy",
    ]
      .filter(Boolean)
      .join(" · ");
    const node = group.items[0].node;
    visible.set(id, {
      scope: "descendant",
      node: {
        ...node,
        row: {
          ...node.row,
          uid: id,
          name: group.label + " × " + group.items.length,
          status,
        },
      },
    });
  }
  // A grouped Pod or scaled-down revision is always a leaf of the ownership tree.
  const links = new Map<string, { edge: GraphEdge; touched: Set<string> }>();
  for (const original of source.edges) {
    const from = hidden.get(original.from) ?? original.from;
    const to = hidden.get(original.to) ?? original.to;
    const edge = { from, to, relation: original.relation };
    const key = edgeId(edge);
    let link = links.get(key);
    if (!link) {
      link = { edge, touched: new Set() };
      links.set(key, link);
    }
    if (from !== original.from) link.touched.add(original.from);
    if (to !== original.to) link.touched.add(original.to);
  }
  const edges = Array.from(links.values(), ({ edge, touched }) => {
    const group = groups.get(edge.from) ?? groups.get(edge.to);
    if (group && touched.size < group.items.length)
      edge.subset = touched.size + "/" + group.items.length;
    return edge;
  });
  return {
    snapshot: { ...source, nodes: [...visible.values()], edges },
    groups,
    containers,
    members,
  };
}
