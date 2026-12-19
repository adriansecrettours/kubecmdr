import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { initialize } from "./cla-initialize.mjs";

const env = {
  GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_ACTOR_ID: "152498",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/cla-initialize.yml@refs/heads/main",
  R2_ACCOUNT_ID: "c".repeat(32),
  R2_ACCESS_KEY_ID: "d".repeat(32),
  R2_SECRET_ACCESS_KEY: "example",
};
const initial = JSON.stringify({
  binding: "0".repeat(64),
  status: "suspended",
  decision: null,
});
function fixture(value, fault) {
  const state = { writes: 0, value };
  state.run = async (cmd, args, options) => {
    assert.equal(cmd, "aws");
    assert.equal(options.env.AWS_MAX_ATTEMPTS, "1");
    assert.equal(args[args.indexOf("--bucket") + 1], "kubecmdr-cla");
    if (args[1] === "head-bucket") return;
    assert.equal(args[args.indexOf("--key") + 1], "v1/order/current");
    if (args[1] === "get-object") {
      if (!state.value)
        throw {
          code: 254,
          stderr: JSON.stringify(
            {
              Code: fault === "denied" ? "AccessDenied" : "NoSuchKey",
              Message: "missing",
            },
            null,
            4,
          ),
        };
      return writeFile(args.at(-1), state.value);
    }
    assert.equal(args[1], "put-object");
    assert.equal(options.env.AWS_ACCESS_KEY_ID, "b".repeat(32));
    assert.equal(args[args.indexOf("--if-none-match") + 1], "*");
    assert.equal(await readFile(args.at(-1), "utf8"), initial);
    state.writes++;
    if (fault === "race") throw Error();
    state.value = fault === "changed" ? "{}" : initial;
    if (fault === "lost") throw Error();
  };
  return state;
}
const first = { ...env, GITHUB_JOB: "preflight" };
const writer = {
  ...env,
  GITHUB_JOB: "initialize",
  R2_ACCESS_KEY_ID: "b".repeat(32),
};
const reader = { ...env, GITHUB_JOB: "verify" };
test("only the writer can create the suspended sentinel and the separate reader must see it", async () => {
  const state = fixture();
  const proof = await initialize(first, state.run);
  await assert.rejects(initialize({ ...reader, EXPECTED: proof }, state.run));
  await initialize({ ...writer, EXPECTED: proof }, state.run);
  assert.equal(state.value, initial);
  await initialize({ ...reader, EXPECTED: proof }, state.run);
  await assert.rejects(initialize({ ...writer, EXPECTED: proof }, state.run));
  const existing = await initialize(first, state.run);
  await initialize({ ...writer, EXPECTED: existing }, state.run);
  state.value = undefined;
  await assert.rejects(
    initialize({ ...writer, EXPECTED: existing }, state.run),
  );
  assert.equal(state.writes, 1);
});
test("initialization refuses wrong scope, prior grants and ambiguous storage outcomes", async () => {
  const EXPECTED = await initialize(first, fixture().run);
  for (const change of [
    { GITHUB_JOB: "other" },
    { GITHUB_WORKFLOW_REF: "other" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF: "refs/heads/other" },
    { GITHUB_RUN_ID: "124" },
    { R2_ACCOUNT_ID: "f".repeat(32) },
    { R2_ACCESS_KEY_ID: env.R2_ACCESS_KEY_ID },
    { EXPECTED: "" },
  ]) {
    const state = fixture();
    await assert.rejects(
      initialize({ ...writer, EXPECTED, ...change }, state.run),
    );
    assert.equal(state.writes, 0);
  }
  for (const value of [
    "{}",
    initial + " ",
    initial.replace("suspended", "open"),
    initial.replace("null", '"' + "a".repeat(64) + '"'),
    initial.replace("0000", "0001"),
  ]) {
    const state = fixture(value);
    for (const stage of [first, writer, reader])
      await assert.rejects(initialize({ ...stage, EXPECTED }, state.run));
    assert.equal(state.writes, 0);
  }
  for (const fault of ["denied", "race", "lost", "changed"]) {
    const state = fixture(undefined, fault);
    await assert.rejects(initialize({ ...writer, EXPECTED }, state.run));
    assert.equal(state.writes, fault === "denied" ? 0 : 1);
  }
});
