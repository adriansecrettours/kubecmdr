import type { Resource } from "./host";
import { record, text } from "./resourceValues";

type Predicate = (labels: Resource) => boolean;
const invalid = () => false;

function isMap(value: unknown): value is Resource {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function compilePodSelector(selector: unknown): Predicate {
  if (!isMap(selector)) return invalid;
  const { matchLabels = {}, matchExpressions = [] } = selector;
  if (!isMap(matchLabels) || !Array.isArray(matchExpressions)) return invalid;
  const tests: Predicate[] = [];
  for (const [key, value] of Object.entries(matchLabels)) {
    if (!key || typeof value !== "string") return invalid;
    tests.push((labels) => labels[key] === value);
  }
  for (const expression of matchExpressions) {
    const { operator, values = [] } = record(expression);
    const key = text(record(expression).key);
    if (!key || !Array.isArray(values)) return invalid;
    if (operator === "Exists" || operator === "DoesNotExist") {
      if (values.length) return invalid;
      tests.push(
        (labels) => Object.hasOwn(labels, key) === (operator === "Exists"),
      );
    } else if (operator === "In" || operator === "NotIn") {
      if (!values.length || values.some((v) => typeof v !== "string"))
        return invalid;
      const allowed = new Set(values);
      // A missing label also satisfies NotIn.
      tests.push((labels) => allowed.has(labels[key]) === (operator === "In"));
    } else return invalid;
  }
  return (labels) => tests.every((test) => test(labels));
}

export function podSelectorIndex() {
  const byNamespace = new Map<string, { id: string; matches: Predicate }[]>();
  return {
    add(namespace: string, id: string, selector: unknown) {
      const bucket = byNamespace.get(namespace) ?? [];
      bucket.push({ id, matches: compilePodSelector(selector) });
      byNamespace.set(namespace, bucket);
    },
    match(namespace: string, pod: Resource) {
      const labels = record(record(pod.metadata).labels);
      const ids: string[] = [];
      for (const resource of byNamespace.get(namespace) ?? []) {
        if (resource.matches(labels)) ids.push(resource.id);
      }
      return ids;
    },
  };
}
