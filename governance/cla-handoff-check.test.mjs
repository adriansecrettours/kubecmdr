import test from "node:test";
import assert from "node:assert/strict";
import { compareHandoff } from "./cla-handoff-check.mjs";
const env = {
  GITHUB_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_SHA: "a".repeat(40),
  GITHUB_RUN_ID: "239",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_REF: "refs/heads/main",
  GITHUB_ACTOR_ID: "152498",
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/cla-handoff-check.yml@refs/heads/main",
  GITHUB_JOB: "intake",
  CLA_HANDOFF_KEY: "b".repeat(64),
  R2_ACCOUNT_ID: "c".repeat(32),
};
test("comparison binds both protected values to one protected run", () => {
  const tag = compareHandoff(env);
  assert.match(tag, /^[a-f0-9]{64}$/);
  assert.notEqual(tag, env.CLA_HANDOFF_KEY);
  const merge = { ...env, GITHUB_JOB: "merge", EXPECTED: tag };
  assert.equal(compareHandoff(merge), undefined);
  for (const diff of [
    { R2_ACCOUNT_ID: "f".repeat(32) },
    { CLA_HANDOFF_KEY: "a".repeat(64) },
    { GITHUB_RUN_ID: "240" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_SHA: "f".repeat(40), GITHUB_WORKFLOW_SHA: "f".repeat(40) },
    { GITHUB_ACTOR_ID: "2" },
    { GITHUB_REF: "refs/heads/feature" },
    { GITHUB_JOB: "reader" },
    { EXPECTED: "" },
    { CLA_MERGE_APP_KEY: "unexpected" },
    { R2_SECRET_ACCESS_KEY: "unexpected" },
  ])
    assert.throws(
      () => compareHandoff({ ...merge, ...diff }),
      /Handoff comparison unavailable/,
    );
});
