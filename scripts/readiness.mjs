import { execFileSync } from "node:child_process";
import { parseDocument } from "yaml";
import { readFileSync } from "node:fs";

const categories = [
  "refs",
  "history",
  "pulls",
  "comments",
  "issues",
  "attachments",
  "workflows",
  "runs",
  "logs",
  "caches",
  "artifacts",
  "releases",
  "organization",
  "privateLinks",
  "rights",
  "distribution",
  "secrets",
  "configuration",
  "reporting",
  "integration",
  "protection",
  "confirmation",
];

function present(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function complete(record) {
  return (
    present(record?.scope) &&
    record.pagination === "complete" &&
    record.disposition === "verified" &&
    Array.isArray(record.findings) &&
    record.findings.every(
      (finding) =>
        present(finding?.id) &&
        finding.disposition === "resolved" &&
        present(finding.resolution),
    )
  );
}

export function blockers(evidence) {
  const unresolved = [];
  const head = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  if (evidence?.revision !== head) unresolved.push("revision");
  const timestamp = evidence?.timestamp;
  if (
    !present(timestamp) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(timestamp) ||
    !(Date.parse(timestamp) <= Date.now()) ||
    new Date(timestamp).toISOString().slice(0, 10) !== timestamp.slice(0, 10)
  )
    unresolved.push("timestamp");
  if (!present(evidence?.reviewer)) unresolved.push("reviewer");
  return unresolved.concat(
    categories.filter((category) => !complete(evidence?.[category])),
  );
}

if (import.meta.main) {
  try {
    const input = readFileSync(0, "utf8");
    const evidence = JSON.parse(input);
    // JSON.parse silently discards earlier entries when a key repeats.
    const document = parseDocument(input, { schema: "json", uniqueKeys: true });
    if (document.errors.length) throw new Error("Ambiguous evidence");
    const unresolved = blockers(evidence);
    console.log(JSON.stringify({ unresolved }));
    if (unresolved.length) process.exitCode = 1;
  } catch {
    console.error("Cannot validate publication evidence or determine HEAD.");
    process.exitCode = 2;
  }
}
