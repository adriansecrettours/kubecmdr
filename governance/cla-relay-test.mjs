import { sealLab } from "./cla-order-session.mjs";
import {
  createHash,
  generateKeyPairSync,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { connect, identity } from "./cla-socket.mjs";
import { readerEndpoint, writerEndpoint } from "./cla-private-link.mjs";
import { relay, replyWorker } from "./cla-relay.mjs";
import { withStorage } from "./cla-storage.mjs";

function check(ok) {
  if (!ok) throw Error("Relay rehearsal unavailable");
}
const hash = (data) =>
  createHash("sha256").update(JSON.stringify(data)).digest("hex");
function scope(env, expiry, key) {
  const run = env.GITHUB_RUN_ID,
    expiresAt = Number(expiry);
  check(
    Number.isSafeInteger(expiresAt) &&
      expiresAt > Date.now() &&
      expiresAt - Date.now() <= 60000 &&
      /^[\w-]{43}$/.test(key),
  );
  const binding = hash(["lab-order", env.GITHUB_SHA, run, key]);
  return { binding, run, expiresAt, commitment: hash(["lab-proof", binding]) };
}
const message = (options, nonce) =>
  Buffer.from(JSON.stringify(["kubecmdr/relay-test/v1", options, nonce]));
export async function exchange(env, role, channel, run, report, trio = false) {
  const hello = await channel.read();
  if (role === "reader") {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const key = publicKey.export({ format: "jwk" }).x;
    const options = scope(env, hello, key);
    return withStorage(
      "relay-reader",
      { ...env, binding: options.binding },
      async (read) => {
        const receive = readerEndpoint(options, read, (row) =>
          sign(null, message(options, row.relay.challenge), privateKey),
        );
        channel.send(key);
        for (let i = 0; i < 2; i++)
          channel.send(await receive(await channel.read()));
        if (trio) check((await channel.read()) === "complete");
      },
      run,
      report,
    );
  }
  const [expiry, key, packet, ...extra] = hello.split(".");
  check(!extra.length && /^\d{13}$/.test(expiry));
  const options = scope(env, expiry, key);
  const scopedEnv = { ...env, binding: options.binding };
  if (role === "intake") {
    check(trio && packet === undefined);
    return withStorage(
      "relay-merge",
      scopedEnv,
      async () => {
        channel.send(sealLab(scopedEnv));
        const receipt = await channel.read();
        check(/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(receipt));
        return receipt;
      },
      run,
      report,
    );
  }
  check(role === "merge" && (trio ? Boolean(packet) : packet === undefined));
  const publicKey = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: key },
  });
  await withStorage(
    trio ? "relay-scoped" : "relay-merge",
    { ...scopedEnv, CLA_SEALED_SESSION: packet },
    async (store, replies, latest) => {
      const sender = relay(store, options);
      const answer = replyWorker(
        replies,
        options,
        writerEndpoint(options, async (digest) => {
          channel.send(digest);
          return channel.read();
        }),
      );
      let row = await sender.read();
      for (const round of [1, 2]) {
        const nonce = randomBytes(32).toString("hex");
        row = await sender.ask(row, round, nonce, () => answer());
        check(
          verify(
            null,
            message(options, nonce),
            publicKey,
            Buffer.from(row.relay.answer, "base64url"),
          ),
        );
      }
      if (trio) {
        channel.send(latest() + "." + hash(row));
        check((await channel.read()) === "complete");
      }
    },
    run,
    report,
  );
}
async function main(env, role) {
  check(
    ["reader", "intake", "merge"].includes(role) &&
      env.GITHUB_JOB === role &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/.github/workflows/cla-relay-test.yml@refs/heads/main" &&
      env.CLA_REHEARSAL_BUCKET === "kubecmdr-cla-rehearsal",
  );
  const jwt = await identity(env, role, true, true);
  const channel = await connect(role, jwt, true, true);
  try {
    const hello = await channel.read();
    const duplicate = await connect(role, jwt, true, true);
    try {
      check((await duplicate.read()) === "reserved");
    } finally {
      duplicate.close();
    }
    console.log("Authenticated duplicate refused.");
    let first = true;
    await exchange(
      env,
      role,
      {
        send: channel.send,
        read: () => {
          if (first) {
            first = false;
            return hello;
          }
          return channel.read();
        },
      },
      undefined,
      console.error,
      true,
    );
    console.log(
      role === "reader"
        ? "Both independent challenge reads and signatures passed."
        : role === "merge"
          ? "Scoped handoff and both signatures verified."
          : "Withdrawal blocked stale authorization. Synthetic cleanup passed.",
    );
  } finally {
    channel.close();
  }
}
if (import.meta.main)
  try {
    await main(process.env, process.argv[2]);
  } catch {
    console.error("Isolated exchange failed.");
    process.exitCode = 1;
  }
