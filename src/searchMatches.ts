export type Hit = { start: number; end: number };
export function findHits(
  text: string,
  query: string,
  sensitive = false,
): Hit[] {
  if (!query) return [];
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(literal, sensitive ? "gu" : "giu");
  const hits: Hit[] = [];
  for (let match; (match = pattern.exec(text));)
    hits.push({ start: match.index, end: pattern.lastIndex });
  return hits;
}
export function filterLines(text: string, hits: Hit[]) {
  const lines: string[] = [];
  let end = 0;
  for (const { start } of hits) {
    if (start < end) continue;
    const from = text.lastIndexOf("\n", start - 1) + 1;
    const newline = text.indexOf("\n", start);
    end = newline < 0 ? text.length : newline + 1;
    lines.push(text.slice(from, end));
  }
  return { text: lines.join(""), count: lines.length };
}
