import { test } from "node:test";
import assert from "node:assert/strict";
import { probe } from "./cla-coordinate-probe.mjs";
const env = {
  GITHUB_JOB: "probe_reader",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_REF: "refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_ACTOR_ID: "152498",
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_RUN_ID: "100",
  GITHUB_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/cla-coordinate.yml@refs/heads/main",
};
test("coordinator probe rejects live roles, credentials and wrong workflow before requesting identity", async () => {
  let called = false;
  for (const change of [
    { GITHUB_JOB: "reader" },
    { CLA_MERGE_APP_KEY: "fixture" },
    { R2_ACCOUNT_ID: "fixture" },
    { GITHUB_WORKFLOW_SHA: "b".repeat(40) },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_WORKFLOW_REF: "other" },
  ]) {
    await assert.rejects(
      probe({ ...env, ...change }, "reader", () => {
        called = true;
      }),
    );
  }
  assert.equal(called, false);
});
test("all three roles bind the handoff and two exchanges to the exact run", async () => {
  const events = [];
  const channels = {};
  const waiting = {};
  const deliver = (role, text) => {
    if (waiting[role]) {
      const resolve = waiting[role];
      delete waiting[role];
      resolve(text);
    } else channels[role].push(text);
  };
  const run = async (role) => {
    channels[role] = role === "intake" ? ["ready"] : [];
    let connections = 0;
    const dial = async (name, token, lab, live) => {
      assert.deepEqual([name, token, lab, live], [role, role, false, true]);
      if (++connections === 2) return { read: () => "reserved", close() {} };
      return {
        close() {},
        read: () =>
          channels[role].length
            ? channels[role].shift()
            : new Promise((resolve) => {
                waiting[role] = resolve;
              }),
        send(value) {
          events.push([role, value.length]);
          if (role === "intake") deliver("intake", "delivered");
          deliver(role === "merge" ? "reader" : "merge", value);
        },
      };
    };
    await probe(
      { ...env, GITHUB_JOB: "probe_" + role },
      role,
      async () => role,
      dial,
    );
    assert.equal(connections, 2);
  };
  await Promise.all(["reader", "merge", "intake"].map(run));
  assert.deepEqual(events, [
    ["intake", 86],
    ["merge", 64],
    ["reader", 151],
    ["merge", 64],
    ["reader", 151],
  ]);
});
test("wrong handoff or missing replay refusal stops before either challenge", async () => {
  for (const frames of [
    ["wrong", "reserved"],
    ["wrong", "allowed"],
  ]) {
    let sent = false;
    await assert.rejects(
      probe(
        { ...env, GITHUB_JOB: "probe_merge" },
        "merge",
        async () => "fixture",
        async () => ({
          read: () => frames.shift(),
          send() {
            sent = true;
          },
          close() {},
        }),
      ),
    );
    assert.equal(sent, false);
  }
});
