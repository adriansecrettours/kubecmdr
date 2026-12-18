import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { probeSigner, loadSigner } from "./cla-signing.mjs";

const encode = (key, type) =>
  key.export({ type, format: "der" }).toString("base64");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pin = encode(publicKey, "spki");
const env = {
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_ACTOR_ID: "152498",
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/cla-signing.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_RUN_ID: "123",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: "a".repeat(40),
  GITHUB_WORKFLOW_SHA: "a".repeat(40),
  CLA_COVERAGE_SIGNING_KEY: encode(privateKey, "pkcs8"),
};
test("isolated probe verifies possession without returning a signature", () => {
  assert.equal(probeSigner(env, pin), undefined);
  assert.ok(loadSigner(env.CLA_COVERAGE_SIGNING_KEY, pin).equals(privateKey));
});
for (const field of Object.keys(env))
  test("reject altered " + field, () => {
    assert.throws(() => probeSigner({ ...env, [field]: "wrong" }, pin), {
      message: "CLA signing unavailable",
    });
  });
test("reject swapped, missing, noncanonical or non-Ed25519 keys", () => {
  const other = generateKeyPairSync("ed25519");
  const wrong = generateKeyPairSync("x25519");
  for (const [key, expected] of [
    [env.CLA_COVERAGE_SIGNING_KEY, null],
    [encode(other.privateKey, "pkcs8"), pin],
    [env.CLA_COVERAGE_SIGNING_KEY + "!", pin],
    [encode(wrong.privateKey, "pkcs8"), encode(wrong.publicKey, "spki")],
  ])
    assert.throws(() => loadSigner(key, expected), {
      message: "CLA signing unavailable",
    });
});

test("protected probe rejects a valid key from the synthetic rehearsal", () => {
  assert.throws(() => probeSigner(env), { message: "CLA signing unavailable" });
});
