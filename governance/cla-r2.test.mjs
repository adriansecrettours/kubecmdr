import { participationFixture } from "./fixtures.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { githubAcceptance } from "./cla-github.mjs";
import { r2Store } from "./cla-r2.mjs";

const accountId = "a".repeat(32);
const record = {
  repoId: 1493706001,
  revision: "e".repeat(64),
  authorId: 42,
  commentId: 101,
  prNumber: 8,
  createdAt: 1800000000000,
  active: true,
  senderId: 42,
  nodeId: "IC_test",
};
const key = "1493706001/101";

function fixture() {
  const objects = new Map();
  class S3 {
    constructor(options) {
      assert.equal(
        options.endpoint,
        "https://" + accountId + ".eu.r2.cloudflarestorage.com",
      );
      assert.equal(options.forcePathStyle, true);
      assert.equal(options.region, "auto");
    }
    async putObject({ Bucket, Key, Body, IfNoneMatch }) {
      assert.equal(Bucket, "kubecmdr-cla");
      assert.match(Key, /^v1\/(acceptance|blocked)\/[a-f0-9]{64}$/);
      assert.equal(IfNoneMatch, "*");
      if (objects.has(Key)) throw { $metadata: { httpStatusCode: 412 } };
      objects.set(Key, Body);
      return { $metadata: { httpStatusCode: 200 } };
    }
    async getObject({ Bucket, Key }) {
      assert.equal(Bucket, "kubecmdr-cla");
      if (!objects.has(Key))
        throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
      const value = objects.get(Key);
      return {
        ContentLength: Buffer.byteLength(value),
        Body: { transformToString: async () => value },
      };
    }
  }
  const options = {
    S3,
    accountId,
    credentials: { accessKeyId: "synthetic", secretAccessKey: "synthetic" },
  };
  return { objects, options, store: r2Store(options) };
}
test("create once and preserve the original after invalidation", async () => {
  const { objects, store } = fixture();
  assert.equal(await store.lookup(key), null);
  assert.deepEqual(
    await Promise.all([store.insert(key, record), store.insert(key, record)]),
    [true, false],
  );
  assert.deepEqual(await store.lookup(key), record);
  await store.invalidate(key);
  await store.invalidate(key);
  assert.equal(await store.lookup(key), null);
  assert.equal(await store.insert(key, record), false);
  assert.equal(objects.size, 2);
  assert.ok([...objects.values()].includes(JSON.stringify(record)));
});
test("prior deletion prevents storage of delayed acceptance", async () => {
  const { objects, store } = fixture();
  await store.invalidate(key);
  assert.equal(await store.insert(key, record), false);
  assert.equal(objects.size, 1);
});
test("reject arbitrary data and destinations", async () => {
  const { objects, options, store } = fixture();
  assert.throws(() => r2Store({ ...options, accountId: "untrusted.example" }));
  await assert.rejects(store.lookup("../other"));
  for (const extra of [
    { body: "private" },
    { active: false },
    { commentId: 102 },
    { senderId: 11 },
    { revision: "old" },
  ]) {
    await assert.rejects(store.insert(key, { ...record, ...extra }));
  }
  assert.equal(objects.size, 0);
});
test("do not treat outages or corrupt evidence as missing records", async () => {
  const { objects, options, store } = fixture();
  await store.insert(key, record);
  objects.set([...objects.keys()][0], "bad JSON");
  await assert.rejects(store.lookup(key), {
    message: "CLA storage unavailable",
  });
  options.S3.prototype.getObject = async () => {
    throw Error("private");
  };
  await assert.rejects(store.insert(key, record), {
    message: "CLA storage unavailable",
  });
});

test("GitHub creation and deletion flow through the R2 callbacks", async () => {
  const { store } = fixture();
  const terms = Buffer.from("synthetic");
  const revision = createHash("sha256").update(terms).digest("hex");
  const env = {
    GITHUB_EVENT_NAME: "issue_comment",
    GITHUB_REPOSITORY: "dadasco/kubecmdr",
    GITHUB_REPOSITORY_ID: String(record.repoId),
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_REF:
      "dadasco/kubecmdr/.github/workflows/cla.yml@refs/heads/main",
  };
  const root = "https://api.github.com/repos/dadasco/kubecmdr";
  const date = new Date(record.createdAt).toISOString().replace(".000", "");
  const user = { type: "User", id: 42 };
  const comment = {
    id: 101,
    user,
    node_id: "IC_test",
    created_at: date,
    updated_at: date,
    issue_url: root + "/issues/8",
    performed_via_github_app: null,
    body: "I agree to the kubecmdr CLA (SHA-256 " + revision + ").",
  };
  const event = {
    action: "created",
    repository: { id: record.repoId, full_name: env.GITHUB_REPOSITORY },
    issue: {
      number: 8,
      state: "open",
      pull_request: { url: root + "/pulls/8" },
    },
    sender: user,
    comment,
  };
  const adapter = githubAcceptance({
    ...store,
    terms,
    revision,
    effectiveAt: record.createdAt,
    now: () => record.createdAt,
    call: async (path, method, payload) =>
      payload?.variables?.number === 8
        ? {
            data: {
              repository: {
                databaseId: record.repoId,
                pullRequest: participationFixture(date),
              },
            },
          }
        : path === "/graphql"
          ? {
              data: {
                node: {
                  id: comment.node_id,
                  body: comment.body,
                  isMinimized: false,
                  lastEditedAt: null,
                  editor: null,
                  author: { __typename: "User", databaseId: 42 },
                  pullRequest: {
                    number: 8,
                    repository: { databaseId: record.repoId },
                  },
                },
              },
            }
          : comment,
  });
  await adapter.handle(env, event);
  assert.deepEqual(await store.lookup(key), { ...record, revision });
  await adapter.readComment(42, revision, 101, 8);
  await adapter.handle(env, { ...event, action: "deleted" });
  await assert.rejects(adapter.readComment(42, revision, 101, 8));
});
