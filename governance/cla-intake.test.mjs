import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { approvedDocuments } from "./cla-intake.mjs";

const terms = Buffer.from("Effective agreement");
const notice = Buffer.from("Effective notice");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const approval = {
  revision: digest(terms),
  privacy: digest(notice),
  effectiveAt: 1800000000000,
};
test("disabled intake exits before reading an event or opening storage", () => {
  const child = spawnSync(process.execPath, ["governance/cla-intake.mjs"], {
    encoding: "utf8",
    env: {
      CLA_COLLECTION_ENABLED: "true",
      GITHUB_EVENT_PATH: "missing",
      R2_SECRET_ACCESS_KEY: "example",
    },
  });
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.equal(child.stderr.trim(), "CLA intake unavailable.");
});
test("require both approved document hashes and the effective instant", () => {
  const valid = () =>
    approvedDocuments(approval, terms, notice, approval.effectiveAt);
  assert.equal(valid().revision, approval.revision);
  for (const args of [
    [null, terms, notice],
    [approval, notice, terms],
    [approval, terms, terms],
    [approval, terms, notice, approval.effectiveAt - 1],
  ]) {
    assert.throws(() =>
      approvedDocuments(
        args[0],
        args[1],
        args[2],
        args[3] ?? approval.effectiveAt,
      ),
    );
  }
  for (const path of ["CLA.md", "docs/contributor-privacy.md"]) {
    const closed = readFileSync(path);
    assert.throws(() =>
      approvedDocuments(
        { ...approval, revision: digest(closed), privacy: digest(closed) },
        closed,
        closed,
        approval.effectiveAt,
      ),
    );
  }
});

test("reader exposes only lookup and production storage never runs rehearsal cleanup", async () => {
  const { withStorage } = await import("./cla-storage.mjs");
  const env = {
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "example",
    R2_SECRET_ACCESS_KEY: "example-secret",
  };
  const calls = [];
  const run = async (cmd, args) => {
    const key = args[args.indexOf("--key") + 1];
    assert.match(key, /^v1\/(acceptance|blocked)\/[a-f0-9]{64}$/);
    calls.push(args[1]);
    if (args[1] === "get-object")
      throw {
        stderr:
          "An error occurred (NoSuchKey) when calling the GetObject operation",
      };
  };
  await withStorage(
    "reader",
    env,
    async (store) => {
      assert.deepEqual(Object.keys(store), ["lookup"]);
      assert.equal(await store.lookup("1493706001/101"), null);
    },
    run,
  );
  await withStorage(
    "intake",
    env,
    (store) => store.invalidate("1493706001/101"),
    run,
  );
  await assert.rejects(withStorage("unknown", env, async () => {}, run));
  assert.deepEqual(calls, ["get-object", "put-object"]);
});
