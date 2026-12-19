import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { privateReader } from "./cla-reader.mjs";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const hash = (b) => createHash("sha256").update(b).digest("hex");
const scope = {
  repoId: 1493706001,
  sourceRepoId: 20,
  prNumber: 8,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
};
function fixture() {
  const terms = Buffer.from("Synthetic terms"),
    notice = Buffer.from("Synthetic notice");
  return {
    terms,
    notice,
    now: () => 1800000000000,
    policy: {
      revision: hash(terms),
      privacy: hash(notice),
      effectiveAt: 1799999999000,
      collectionAt: 1799999999000,
    },
    store: { lookup: async () => null },
    call: async () => {
      throw Error("private diagnostic");
    },
    currentCommit: Object.assign(async () => "a".repeat(40), {
      binding: () => "d".repeat(64),
    }),
    requireOpen: async (binding) => binding === "d".repeat(64),
    currentDigest: async () => null,
    readObject: async () => null,
    encodedKey: privateKey
      .export({ format: "der", type: "pkcs8" })
      .toString("base64"),
    publicPin: publicKey
      .export({ format: "der", type: "spki" })
      .toString("base64"),
  };
}
const unavailable = { message: "Private CLA coverage unavailable" };
for (const [name, change] of Object.entries({
  noApproval: (f) => (f.policy = null),
  future: (f) => (f.policy.collectionAt = 1800000000001),
  terms: (f) => (f.terms = Buffer.from("different")),
  privacy: (f) => (f.notice = Buffer.from("different")),
  signer: (f) => (f.publicPin = "wrong"),
  write: (f) => (f.store.insert = () => {}),
  noObject: (f) => delete f.readObject,
  noOrder: (f) => delete f.requireOpen,
  noWindow: (f) => delete f.currentCommit,
  noCustodian: (f) => delete f.currentDigest,
}))
  test("reject private reader setup: " + name, () => {
    const f = fixture();
    change(f);
    assert.throws(() => privateReader(scope, f), unavailable);
  });
test("reject other revisions before private lookups and suppress provider errors", async () => {
  const f = fixture();
  let reads = 0;
  f.call = async () => {
    reads++;
    throw Error("private diagnostic");
  };
  const reader = privateReader(scope, f);
  assert.deepEqual(Object.keys(reader), ["request"]);
  const challenge = {
    ...scope,
    revision: f.policy.revision,
    domain: "kubecmdr/cla-coverage/v1",
    nonce: "e".repeat(64),
  };
  for (const key of Object.keys(scope))
    await assert.rejects(
      reader.request({ ...challenge, [key]: null }),
      unavailable,
    );
  assert.equal(reads, 0);
  await assert.rejects(reader.request(challenge), unavailable);
  assert.equal(reads, 1);
});

test("do not renew an old evaluation or read private records after expiry", async () => {
  const f = fixture();
  let reads = 0;
  f.call = async () => {
    reads++;
    throw Error();
  };
  let time = f.now();
  f.now = () => time;
  const reader = privateReader(scope, f);
  time += 60000;
  await assert.rejects(
    reader.request({
      ...scope,
      revision: f.policy.revision,
      domain: "kubecmdr/cla-coverage/v1",
      nonce: "e".repeat(64),
    }),
    unavailable,
  );
  assert.equal(reads, 0);
});

test("reject a suspended or mismatched order before participant access", async () => {
  for (const response of [false, null, undefined, "open"]) {
    const f = fixture();
    let calls = 0;
    f.call = async () => {
      calls++;
      throw Error();
    };
    f.requireOpen = async (binding) => {
      assert.equal(binding, "d".repeat(64));
      return response;
    };
    const reader = privateReader(scope, f);
    await assert.rejects(
      reader.request({
        ...scope,
        revision: f.policy.revision,
        domain: "kubecmdr/cla-coverage/v1",
        nonce: "e".repeat(64),
      }),
      unavailable,
    );
    assert.equal(calls, 0);
  }
});

test("production order reads require the exact open binding and never write", async () => {
  const { withStorage } = await import("./cla-storage.mjs");
  const { writeFile } = await import("node:fs/promises");
  const binding = "d".repeat(64);
  let status = "open";
  const reads = [];
  const run = async (cmd, args) => {
    reads.push([args[1], args[args.indexOf("--key") + 1]]);
    await writeFile(
      args.at(-1),
      JSON.stringify({
        binding,
        status,
        decision: status === "consumed" ? "e".repeat(64) : null,
      }),
    );
    return { stdout: JSON.stringify({ ETag: '"' + "a".repeat(32) + '"' }) };
  };
  await withStorage(
    "reader",
    {
      R2_ACCOUNT_ID: "a".repeat(32),
      R2_ACCESS_KEY_ID: "example",
      R2_SECRET_ACCESS_KEY: "example",
    },
    async (_, __, check) => {
      assert.equal(await check(binding), true);
      await assert.rejects(check("e".repeat(64)));
      status = "consumed";
      await assert.rejects(check(binding));
      status = "suspended";
      await assert.rejects(check(binding));
    },
    run,
  );
  assert.deepEqual(reads, Array(4).fill(["get-object", "v1/order/current"]));
});

test("production approval refuses a replacement signer or an integration target", async () => {
  const { readFileSync } = await import("node:fs");
  const { approved } = await import("./cla-activation.mjs");
  const f = fixture();
  assert.throws(
    () => privateReader({ ...scope, sourceRepoId: scope.repoId }, f),
    unavailable,
  );
  Object.assign(f, {
    policy: approved,
    terms: readFileSync("CLA.md"),
    notice: readFileSync("docs/contributor-privacy.md"),
    activationRecord: readFileSync("docs/cla-activation.md"),
    collectionEnabled: "true",
  });
  assert.throws(() => privateReader(scope, f), unavailable);
});
