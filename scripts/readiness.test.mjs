import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { blockers } from "./readiness.mjs";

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
