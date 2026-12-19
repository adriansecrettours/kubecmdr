import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { approvedDocuments, intakeAdapter } from "./cla-intake.mjs";

const terms = Buffer.from("Effective agreement");
const notice = Buffer.from("Effective notice");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const approval = {
  revision: digest(terms),
  privacy: digest(notice),
  effectiveAt: 1800000000000,
  collectionAt: 1800000000000,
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
  // Freeze the closed texts for comparison. These hashes cannot enable intake.
  const closedTexts = {
    "CLA.md":
      "8b0cb1dc5e8f7586646bf37f4ebf79cd8dd79331abeae9883249a1f41cc5987c",
    "docs/contributor-privacy.md":
      "dbdbabd0067239cd49bde9688d5f403434a6492c3f23e0809eae41891fa5d4bc",
  };
  const record = readFileSync("docs/cla-activation.md", "utf8");
  assert.match(record, /Collection is closed/);
  for (const [path, expected] of Object.entries(closedTexts)) {
    assert.ok(record.includes(expected), path);
    const closed = readFileSync(path);
    assert.equal(digest(closed), expected, path);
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
    assert.equal(args[args.indexOf("--bucket") + 1], "kubecmdr-cla");
    const key = args[args.indexOf("--key") + 1];
    if (args[args.indexOf("--key") + 1] === "v1/order/current") {
      assert.equal(args[1], "get-object");
      const { writeFile } = await import("node:fs/promises");
      await writeFile(
        args.at(-1),
        JSON.stringify({
          binding: "b".repeat(64),
          status: "suspended",
          decision: null,
        }),
      );
      return { stdout: JSON.stringify({ ETag: '"' + "e".repeat(32) + '"' }) };
    }
    assert.match(key, /^v1\/(acceptance|blocked)\/[a-f0-9]{64}$/);
    calls.push(args[1]);
    if (args[1] === "get-object" && key.startsWith("v1/blocked/")) {
      const { writeFile } = await import("node:fs/promises");
      return writeFile(args.at(-1), '{"active":false}');
    }
    if (args[1] === "get-object")
      throw {
        code: 254,
        stderr: JSON.stringify(
          { Code: "NoSuchKey", Message: "The specified key does not exist." },
          null,
          4,
        ),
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
  assert.deepEqual(calls, ["get-object", "put-object", "get-object"]);
});

test("pin a separate collection start no earlier than the terms", () => {
  const time = approval.effectiveAt + 1000;
  for (const collectionAt of [
    undefined,
    0,
    approval.effectiveAt - 1,
    time + 1,
    "today",
    time - 0.1,
  ]) {
    assert.throws(() =>
      approvedDocuments({ ...approval, collectionAt }, terms, notice, time),
    );
  }
  const documents = approvedDocuments(
    { ...approval, collectionAt: time },
    terms,
    notice,
    time,
  );
  assert.equal(documents.effectiveAt, time);
});

test("reject a queued pre-opening confirmation before contacting GitHub or storage", async () => {
  const start = approval.effectiveAt + 1000;
  const calls = [];
  const adapter = intakeAdapter({
    policy: { ...approval, collectionAt: start },
    terms,
    notice,
    now: () => start,
    call: async () => calls.push("github"),
    store: {
      insert: async () => calls.push("write"),
      invalidate: async () => calls.push("block"),
    },
  });
  const env = {
    GITHUB_EVENT_NAME: "issue_comment",
    GITHUB_REPOSITORY: "dadasco/kubecmdr",
    GITHUB_REPOSITORY_ID: "1493706001",
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_REF:
      "dadasco/kubecmdr/.github/workflows/cla.yml@refs/heads/main",
  };
  const user = { type: "User", id: 42 };
  const date = new Date(approval.effectiveAt).toISOString().replace(".000", "");
  const root = "https://api.github.com/repos/dadasco/kubecmdr";
  const event = {
    action: "created",
    repository: { id: 1493706001, full_name: env.GITHUB_REPOSITORY },
    issue: {
      number: 8,
      state: "open",
      pull_request: { url: root + "/pulls/8" },
    },
    sender: user,
    comment: {
      id: 101,
      user,
      node_id: "IC_test",
      created_at: date,
      updated_at: date,
      issue_url: root + "/issues/8",
      performed_via_github_app: null,
      body: adapter.sentence,
    },
  };
  await assert.rejects(adapter.handle(env, event));
  assert.deepEqual(calls, []);
  await adapter.handle(env, { ...event, action: "deleted" });
  assert.deepEqual(calls, ["block"]);
});

test("guard the creation write and block a receipt when main moves during storage", async () => {
  const { guardCreation } = await import("./cla-intake.mjs");
  const key = "1493706001/101";
  const sha = "a".repeat(40);
  const env = { GITHUB_SHA: sha, GITHUB_WORKFLOW_SHA: sha };
  for (const scenario of [
    "before",
    "during",
    "outage",
    "late",
    "duplicate",
    "ok",
  ]) {
    const calls = [];
    let reads = 0;
    const call = async () => {
      reads++;
      if (scenario === "outage" && reads === 2) throw Error("offline");
      const moved =
        scenario === "before" || (scenario === "during" && reads === 2);
      return { protected: true, commit: { sha: moved ? "b".repeat(40) : sha } };
    };
    const store = {
      async insert(k) {
        calls.push(["insert", k]);
        return scenario !== "duplicate";
      },
      async invalidate(k) {
        calls.push(["invalidate", k]);
      },
    };
    const guarded = guardCreation(
      store,
      env,
      call,
      () => 1800000000000 + (scenario === "late" && reads === 2 ? 900001 : 0),
    );
    const save = () => guarded.insert(key, { createdAt: 1800000000000 });
    if (["ok", "duplicate"].includes(scenario))
      assert.equal(await save(), scenario === "ok");
    else await assert.rejects(save);
    assert.deepEqual(
      calls,
      scenario === "before"
        ? []
        : ["during", "outage", "late"].includes(scenario)
          ? [
              ["insert", key],
              ["invalidate", key],
            ]
          : [["insert", key]],
    );
  }
});

test("pausing collection blocks new submissions but leaves withdrawal processing available", async () => {
  const { requireIntakeAction } = await import("./cla-intake.mjs");
  for (const flag of [undefined, "false", "TRUE", "true"]) {
    for (const action of ["edited", "deleted"])
      requireIntakeAction(flag, action);
    if (flag === "true") requireIntakeAction(flag, "created");
    else assert.throws(() => requireIntakeAction(flag, "created"));
    assert.throws(() => requireIntakeAction(flag, "unknown"));
  }
});

test("production invalidation orders suspension before the marker and preserves a racing decision", async () => {
  const { withStorage } = await import("./cla-storage.mjs");
  const { readFile, writeFile } = await import("node:fs/promises");
  const env = {
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "example",
    R2_SECRET_ACCESS_KEY: "example",
  };
  for (const scenario of [
    "open",
    "race",
    "reopened",
    "unknown",
    "corrupt",
    "lost",
    "suspended",
  ]) {
    let state = {
      binding: "a".repeat(64),
      status: scenario === "suspended" ? "suspended" : "open",
      decision: null,
    };
    let writes = 0,
      marked = false;
    const run = async (cmd, args, options) => {
      const key = args[args.indexOf("--key") + 1];
      assert.equal(args[args.indexOf("--bucket") + 1], "kubecmdr-cla");
      assert.equal(options.env.AWS_MAX_ATTEMPTS, "1");
      if (key.startsWith("v1/blocked/")) {
        if (args[1] === "put-object") {
          assert.equal(state.status, "suspended");
          marked = true;
          if (scenario === "reopened")
            state = { binding: "f".repeat(64), status: "open", decision: null };
        } else await writeFile(args.at(-1), '{"active":false}');
        return;
      }
      assert.equal(key, "v1/order/current");
      const tag = '"' + digest(JSON.stringify(state)).slice(0, 32) + '"';
      if (args[1] === "get-object") {
        if (scenario === "unknown") throw Error("unavailable");
        await writeFile(
          args.at(-1),
          scenario === "corrupt" ? "{}" : JSON.stringify(state),
        );
        return { stdout: JSON.stringify({ ETag: tag }) };
      }
      assert.equal(args[1], "put-object");
      assert.equal(args[args.indexOf("--if-match") + 1], tag);
      writes++;
      if (scenario === "race" && writes === 1) {
        state = { ...state, status: "consumed", decision: "b".repeat(64) };
        throw {
          code: 254,
          stderr: JSON.stringify(
            { Code: "PreconditionFailed", Message: "Conflict" },
            null,
            4,
          ),
        };
      }
      const next = JSON.parse(await readFile(args.at(-1), "utf8"));
      assert.deepEqual(next, { ...state, status: "suspended" });
      state = next;
      if (scenario === "lost") throw Error("lost");
      return {
        stdout: JSON.stringify({
          ETag: '"' + digest(JSON.stringify(state)).slice(0, 32) + '"',
        }),
      };
    };
    const result = withStorage(
      "intake",
      env,
      (store) => store.invalidate("1493706001/101"),
      run,
    );
    if (scenario === "reopened") {
      await assert.rejects(result);
      assert.equal(state.status, "suspended");
      assert.equal(writes, 2);
    } else if (["unknown", "corrupt", "lost"].includes(scenario)) {
      await assert.rejects(result, /Suspension unverified/);
      assert.equal(marked, false);
      assert.equal(writes, scenario === "lost" ? 1 : 0);
    } else {
      await result;
      assert.equal(marked, true);
      assert.equal(
        writes,
        scenario === "race" ? 2 : scenario === "open" ? 1 : 0,
      );
    }
  }
});

test("decision withdrawal closes the slot before a permanent, verified marker and preserves prior authorization", async () => {
  const { withStorage } = await import("./cla-storage.mjs");
  const { writeFile, readFile } = await import("node:fs/promises");
  const env = {
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "example",
    R2_SECRET_ACCESS_KEY: "example",
  };
  const target = {
    repoId: 1493706001,
    sourceRepoId: 123,
    prNumber: 5,
    headSha: "a".repeat(40),
    baseSha: "b".repeat(40),
  };
  const key =
    "v1/withdrawn/" +
    digest(
      JSON.stringify({
        domain: "kubecmdr/cla-decisions/v1",
        ...target,
        revision: approval.revision,
        privacy: approval.privacy,
      }),
    );
  for (const fault of [
    "none",
    "consumed",
    "duplicate",
    "unknown",
    "lost",
    "wrong",
    "reopened",
  ]) {
    const decision = fault === "consumed" ? "d".repeat(64) : null;
    let state = {
      binding: "e".repeat(64),
      status: decision ? "consumed" : "open",
      decision,
    };
    let writes = 0,
      marker = fault === "duplicate" ? '{"withdrawn":true}' : null;
    const run = async (cmd, args) => {
      const path = args[args.indexOf("--key") + 1];
      assert.equal(args[args.indexOf("--bucket") + 1], "kubecmdr-cla");
      const tag = () => '"' + digest(JSON.stringify(state)).slice(0, 32) + '"';
      if (path === "v1/order/current") {
        if (args[1] === "get-object")
          await writeFile(args.at(-1), JSON.stringify(state));
        else {
          assert.equal(args[1], "put-object");
          assert.equal(args[args.indexOf("--if-match") + 1], tag());
          const next = JSON.parse(await readFile(args.at(-1), "utf8"));
          assert.deepEqual(next, { ...state, status: "suspended" });
          state = next;
        }
        return { stdout: JSON.stringify({ ETag: tag() }) };
      }
      assert.equal(path, key);
      assert.equal(state.status, "suspended");
      if (args[1] === "get-object") {
        if (!marker)
          throw {
            code: 254,
            stderr: JSON.stringify(
              {
                Code: fault === "unknown" ? "AccessDenied" : "NoSuchKey",
                Message: "error",
              },
              null,
              4,
            ),
          };
        return writeFile(args.at(-1), fault === "wrong" ? "{}" : marker);
      }
      assert.equal(args[1], "put-object");
      assert.equal(args[args.indexOf("--if-none-match") + 1], "*");
      writes++;
      marker = await readFile(args.at(-1), "utf8");
      assert.equal(marker, '{"withdrawn":true}');
      if (fault === "lost") throw Error();
      if (fault === "reopened")
        state = { binding: "f".repeat(64), status: "open", decision: null };
    };
    const result = withStorage(
      "withdrawal",
      env,
      (withdraw) => withdraw(target, approval),
      run,
    );
    if (["unknown", "lost", "wrong", "reopened"].includes(fault))
      await assert.rejects(result);
    else await result;
    assert.equal(
      writes,
      ["duplicate", "unknown"].includes(fault) ? 0 : 1,
      fault,
    );
    assert.equal(state.status, "suspended");
    assert.equal(state.decision, decision);
  }
});
