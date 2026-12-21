import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import { connect, identity } from "./cla-socket.mjs";

const pin = "oFp2e_-hpxGVgtTKq7TxPsWhgMbvRSl90CRevZecpaI";
function check(ok) {
  if (!ok) throw Error("Transport diagnostic unavailable");
}

// Both endpoints independently derive the only two messages permitted.
// A relay cannot choose a key or ask the reader to sign arbitrary data.
export async function diagnostic(env, role, channel, expiry, expected = pin) {
  const run = env.GITHUB_RUN_ID,
    base = env.GITHUB_SHA;
  check(
    /^[1-9]\d{0,15}$/.test(run) &&
      /^[a-f0-9]{40}$/.test(base) &&
      /^\d{13}$/.test(expiry) &&
      ["reader", "merge"].includes(role),
  );
  const current = () => {
    const left = Number(expiry) - Date.now();
    check(left > 0 && left <= 60000);
  };
  current();
  const pub = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: expected },
  });
  let key;
  if (role === "reader") {
    key = createPrivateKey({
      format: "der",
      type: "pkcs8",
      key: Buffer.from(env.CLA_RELAY_DIAGNOSTIC_KEY, "base64"),
    });
    check(createPublicKey(key).equals(pub));
  } else check(!env.CLA_RELAY_DIAGNOSTIC_KEY);
  for (const round of [1, 2]) {
    const message = Buffer.from(
      JSON.stringify([
        "kubecmdr/transport-diagnostic/v1",
        run,
        base,
        expiry,
        round,
      ]),
    );
    const digest = createHash("sha256").update(message).digest("hex");
    current();
    if (key) {
      check((await channel.read()) === digest);
      current();
      channel.send(
        digest + "." + sign(null, message, key).toString("base64url"),
      );
    } else {
      channel.send(digest);
      const reply = await channel.read();
      current();
      check(
        reply.startsWith(digest + ".") &&
          /^[\w-]{86}$/.test(reply.slice(65)) &&
          verify(null, message, pub, Buffer.from(reply.slice(65), "base64url")),
      );
    }
  }
}
async function main(env, role) {
  check(
    ["reader", "merge"].includes(role) &&
      env.GITHUB_JOB === role &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/.github/workflows/cla-external.yml@refs/heads/main",
  );
  const jwt = await identity(env, role, false);
  const channel = await connect(role, jwt, false);
  try {
    const expiry = await channel.read();
    const duplicate = await connect(role, jwt, false);
    try {
      check((await duplicate.read()) === "reserved");
    } finally {
      duplicate.close();
    }
    console.log("Authenticated duplicate refused.");
    await diagnostic(env, role, channel, expiry);
    console.log("Two synthetic transport rounds passed.");
  } finally {
    channel.close();
  }
}
if (import.meta.main)
  try {
    await main(process.env, process.argv[2]);
  } catch {
    console.error("Protected transport test failed.");
    process.exitCode = 1;
  }
