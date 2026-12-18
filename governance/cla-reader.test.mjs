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
