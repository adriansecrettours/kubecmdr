import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { blockers, cutoverIssues } from "./readiness.mjs";

const clean = {
  revision: execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim(),
  timestamp: "2026-01-01T12:00:00Z",
  reviewer: "maintainer",
};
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
for (const category of categories) {
  clean[category] = {
    scope: "all records",
    pagination: "complete",
    disposition: "verified",
    findings: [],
  };
}

test("complete evidence for HEAD", () => assert.deepEqual(blockers(clean), []));
test("missing categories cannot disappear from scope", () => {
  assert.deepEqual(blockers({ ...clean, logs: undefined, rights: undefined }), [
    "logs",
    "rights",
  ]);
  assert.ok(blockers(null).length);
});
test("partial enumeration", () =>
  assert.deepEqual(
    blockers({
      ...clean,
      comments: { ...clean.comments, pagination: "partial" },
    }),
    ["comments"],
  ));
test("verified summary cannot hide an unresolved sensitive finding", () => {
  const secrets = {
    ...clean.secrets,
    findings: [{ id: "F1", disposition: "open" }],
  };
  assert.deepEqual(blockers({ ...clean, secrets }), ["secrets"]);
  secrets.findings[0] = {
    id: "F1",
    disposition: "resolved",
    resolution: "owner verified synthetic fixture",
  };
  assert.deepEqual(blockers({ ...clean, secrets }), []);
});
test("stale revision", () =>
  assert.ok(
    blockers({ ...clean, revision: "a".repeat(40) }).includes("revision"),
  ));
test("unavailable attachment", () =>
  assert.deepEqual(
    blockers({
      ...clean,
      attachments: { ...clean.attachments, disposition: "unavailable" },
    }),
    ["attachments"],
  ));
test("expired log", () =>
  assert.deepEqual(blockers({ ...clean, logs: "unverified" }), ["logs"]));
test("review requires a timestamp, reviewer and scope", () =>
  assert.deepEqual(
    blockers({
      ...clean,
      timestamp: "invalid",
      reviewer: " ",
      history: { ...clean.history, scope: "" },
    }),
    ["timestamp", "reviewer", "history"],
  ));

test("CLI rejects duplicate evidence keys without exposing values", () => {
  const json = JSON.stringify(clean);
  for (const input of [
    json.replace("{", '{"logs":"sentinel-expired",'),
    json.replace(
      '"findings":[]',
      '"findings":[{"id":"sentinel-open"}],"findings":[]',
    ),
  ]) {
    const result = spawnSync(process.execPath, ["scripts/readiness.mjs"], {
      input,
      encoding: "utf8",
    });
    assert.doesNotMatch(result.stdout + result.stderr, /sentinel/);
    assert.equal(result.status, 2);
  }
});
test("CLI accepts clean JSON", () => {
  const result = spawnSync(process.execPath, ["scripts/readiness.mjs"], {
    input: JSON.stringify(clean),
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
});
test("cutover permits only named production gaps and never clears readiness", () => {
  const record = structuredClone(clean);
  for (const [key, id] of Object.entries({
    integration: "protected-review-activation",
    confirmation: "final-confirmation",
    reporting: "github-private-reporting",
    configuration: "external-fork-approval",
    protection: "production-rules",
  })) {
    Object.assign(record[key], {
      disposition: "unverified",
      findings: [
        {
          id,
          disposition: "open",
          limitation: "private plan",
          owner: "operator",
          evidence: "review record",
          test: "live test",
        },
      ],
    });
  }
  assert.deepEqual(cutoverIssues(record), []);
  assert.equal(blockers(record).length, 5);
  const result = spawnSync(
    process.execPath,
    ["scripts/readiness.mjs", "--cutover"],
    { input: JSON.stringify(record), encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).cutoverIssues, []);
  assert.ok(cutoverIssues(clean).includes("premature-confirmation"));
  for (const change of [
    (x) =>
      x.integration.findings.push({ id: "unrelated", disposition: "open" }),
    (x) => (x.integration.findings[0].owner = ""),
    (x) => (x.integration.findings[0].id = "integration-review"),
    (x) => (x.configuration.pagination = "pending"),
    (x) => (x.revision = "bad"),
    (x) => x.secrets.findings.push({ disposition: "open", id: "exposure" }),
    (x) => x.protection.findings.push({ disposition: "resolved", id: "blank" }),
    (x) => delete x.integration,
  ]) {
    const x = structuredClone(record);
    change(x);
    assert.ok(cutoverIssues(x).length, String(change));
  }
});
