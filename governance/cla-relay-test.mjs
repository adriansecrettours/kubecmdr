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
export async function exchange(env, role, channel, run, report) {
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
      },
      run,
      report,
    );
  }
  check(role === "merge" && /^\d{13}\.[\w-]{43}$/.test(hello));
  const [expiry, key] = hello.split(".");
  const options = scope(env, expiry, key);
  const publicKey = createPublicKey({
    format: "jwk",
    key: { kty: "OKP", crv: "Ed25519", x: key },
  });
  await withStorage(
    "relay-merge",
    { ...env, binding: options.binding },
    async (store, replies) => {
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
    },
    run,
    report,
  );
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
        "dadasco/kubecmdr/.github/workflows/cla-relay-test.yml@refs/heads/main" &&
      env.CLA_REHEARSAL_BUCKET === "kubecmdr-cla-rehearsal",
  );
  const jwt = await identity(env, role, true);
  const channel = await connect(role, jwt, true);
  try {
    const hello = await channel.read();
    const duplicate = await connect(role, jwt, true);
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
    );
    console.log(
      role === "reader"
        ? "Both independent challenge reads and signatures passed."
        : "Both signatures verified. Withdrawal blocked stale authorization. Synthetic cleanup passed.",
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
