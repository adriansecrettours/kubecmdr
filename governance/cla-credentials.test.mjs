import test from "node:test";
import assert from "node:assert/strict";
import { probe } from "./cla-credentials.mjs";
const env = {
  GITHUB_RUN_ID: "345",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_ACTOR_ID: "152498",
  GITHUB_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_SHA: "a".repeat(40),
  R2_ACCOUNT_ID: "c".repeat(32),
  R2_ACCESS_KEY_ID: "d".repeat(32),
  R2_SECRET_ACCESS_KEY: "example",
  ROLE: "intake",
};
test("probe only bucket metadata and reject duplicate keys or different accounts", async () => {
  const run = async (cmd, args, options) => {
    assert.equal(cmd, "aws");
    assert.deepEqual(args, [
      "s3api",
      "head-bucket",
      "--bucket",
      "kubecmdr-cla",
      "--endpoint-url",
      "https://" + env.R2_ACCOUNT_ID + ".eu.r2.cloudflarestorage.com",
    ]);
    assert.equal(options.env.GITHUB_TOKEN, undefined);
  };
  const result = await probe(env, run);
  assert.match(result, /^[0-9a-f]{64}:[0-9a-f]{64}$/);
  const reader = { ...env, ROLE: "reader", EXPECTED: result };
  await assert.rejects(probe(reader, run));
  const valid = { ...reader, R2_ACCESS_KEY_ID: "f".repeat(32) };
  assert.equal(await probe(valid, run), undefined);
  for (const change of [
    { EXPECTED: "" },
    { GITHUB_RUN_ID: "456" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF: "refs/heads/other" },
    { R2_ACCOUNT_ID: "evil.test" },
    { GITHUB_WORKFLOW_SHA: "b".repeat(40) },
  ])
    await assert.rejects(probe({ ...valid, ...change }, run));
  await assert.rejects(
    probe(valid, async () => {
      throw Error("denied");
    }),
  );
});
