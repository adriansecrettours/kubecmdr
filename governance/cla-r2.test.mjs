import { syntheticRoundTrip } from "./cla-synthetic.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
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

test("GitHub confirmation, signed coverage and withdrawal flow through R2", async () => {
  const { store } = fixture();
  await syntheticRoundTrip(store);
});
