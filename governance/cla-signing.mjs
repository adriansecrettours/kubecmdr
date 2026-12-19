import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";

// Pin only the public SPKI. A missing pin disables all protected use.
export const coveragePin =
  "MCowBQYDK2VwAyEAVNfI+9jyVGthdgf/UWz7bjyKwKtfQ4JbmUqSuBx/dYs=";

function requireValid(value) {
  if (!value) throw Error("CLA signing unavailable");
}
export function loadSigner(encoded, pin = coveragePin) {
  try {
    requireValid(
      typeof encoded === "string" &&
        encoded.length === 64 &&
        typeof pin === "string",
    );
    const key = createPrivateKey({
      key: Buffer.from(encoded, "base64"),
      format: "der",
      type: "pkcs8",
    });
    requireValid(
      key.asymmetricKeyType === "ed25519" &&
        key.export({ type: "pkcs8", format: "der" }).toString("base64") ===
          encoded &&
        createPublicKey(key)
          .export({ format: "der", type: "spki" })
          .toString("base64") === pin,
    );
    return key;
  } catch {
    throw Error("CLA signing unavailable");
  }
}

export function probeSigner(env, pin = coveragePin) {
  requireValid(
    env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/.github/workflows/cla-signing.yml@refs/heads/main" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      /^[1-9]\d*$/.test(env.GITHUB_RUN_ID) &&
      /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) &&
      env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA,
  );
  const key = loadSigner(env.CLA_COVERAGE_SIGNING_KEY, pin);
  const challenge = Buffer.from(
    [
      "kubecmdr/signer-probe/v1",
      env.GITHUB_RUN_ID,
      env.GITHUB_SHA,
      randomBytes(32).toString("hex"),
    ].join("/"),
  );
  const trusted = createPublicKey({
    key: Buffer.from(pin, "base64"),
    format: "der",
    type: "spki",
  });
  requireValid(verify(null, challenge, trusted, sign(null, challenge, key)));
}

if (import.meta.main) {
  try {
    probeSigner(process.env);
    console.log("CLA signing key matches the approved public key.");
  } catch {
    console.error("CLA signing unavailable");
    process.exitCode = 1;
  }
}
