import { isDeepStrictEqual as same } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { id } from "./github.mjs";

function check(ok) {
  if (!ok) throw Error("CLA relay unavailable");
}
const hex = (text) => typeof text === "string" && /^[a-f0-9]{64}$/.test(text);
export function validateRelay(row) {
  const r = row.relay;
  check(
    row.status === "open" &&
      row.decision === null &&
      !/^0+$/.test(row.binding) &&
      r &&
      Object.keys(r).sort().join() ===
        "answer,challenge,commitment,expiresAt,round,run" &&
      typeof r.run === "string" &&
      id(Number(r.run)) &&
      String(Number(r.run)) === r.run &&
      id(r.expiresAt) &&
      [1, 2].includes(r.round) &&
      hex(r.challenge) &&
      hex(r.commitment) &&
      (r.answer === null ||
        (typeof r.answer === "string" &&
          /^[a-zA-Z0-9_-]{86}$/.test(r.answer) &&
          Buffer.from(r.answer, "base64url").toString("base64url") ===
            r.answer)),
  );
}
export function relayTransition(previous, next) {
  check(
    previous.status === "open" &&
      previous.binding === next.binding &&
      previous.decision === null,
  );
  validateRelay(next);
  const a = previous.relay,
    b = next.relay;
  if (!a) return b.round === 1 && b.answer === null;
  validateRelay(previous);
  if (a.answer === null)
    return b.answer !== null && same({ ...a, answer: b.answer }, b);
  return (
    a.round === 1 &&
    b.round === 2 &&
    b.answer === null &&
    a.challenge !== b.challenge &&
    same({ ...a, round: 2, answer: null, challenge: b.challenge }, b)
  );
}

// All writes use the observed ETag. Poll only after an acknowledged write.
// The final conditional consume must use the exact second answered row.
export function relay(
  store,
  { binding, run, expiresAt, commitment },
  now = Date.now,
) {
  let last = 0;
  function current() {
    const time = now();
    check(
      id(time) && time >= last && time < expiresAt && expiresAt - time <= 60000,
    );
    last = time;
  }
  async function read() {
    current();
    const row = await store.read();
    current();
    check(
      row.binding === binding && row.status === "open" && row.decision === null,
    );
    if (row.relay) {
      validateRelay(row);
      const r = row.relay;
      check(
        r.run === run &&
          r.expiresAt === expiresAt &&
          r.commitment === commitment,
      );
    }
    return row;
  }
  async function write(old, next) {
    current();
    check(
      relayTransition(old, next) && (await store.replace(old, next)) === true,
    );
    current();
  }
  async function answer(old, sign) {
    validateRelay(old);
    const r = old.relay;
    check(same(old, await read()) && r.answer === null);
    const bytes = await sign(r.challenge);
    check(Buffer.isBuffer(bytes) && bytes.length === 64);
    const next = {
      ...old,
      relay: { ...r, answer: bytes.toString("base64url") },
    };
    await write(old, next);
    return next;
  }
  async function ask(old, round, challenge, afterWrite) {
    const next = {
      ...old,
      relay: { run, round, challenge, commitment, expiresAt, answer: null },
    };
    await write(old, next);
    if (afterWrite) await afterWrite(structuredClone(next));
    for (let i = 0; i < 60; i++) {
      const seen = await read();
      if (!same(seen, next)) {
        check(relayTransition(next, seen));
        return seen;
      }
      await delay(500);
    }
    throw Error("Missing CLA response");
  }
  return { ask, answer, read };
}

// Only the writer sees the scoped session. The reader receives a copy of
// the pending row and cannot choose the write target or replacement body.
export function replyWorker(store, options, sign, now = Date.now) {
  const link = relay(store, options, now);
  let ready = true,
    prior;
  return async function respond() {
    check(ready);
    ready = false;
    for (let i = 0; i < 60; i++) {
      const row = await link.read();
      if (prior ? same(prior, row) : !row.relay) {
        await delay(500);
        continue;
      }
      check(
        row.relay?.answer === null &&
          (prior ? relayTransition(prior, row) : row.relay.round === 1),
      );
      prior = await link.answer(row, () => sign(structuredClone(row)));
      ready = prior.relay.round === 1;
      return;
    }
    throw Error("Missing CLA challenge");
  };
}

// Exercise only the synthetic session under the random rehearsal prefix.
export async function rehearseRelay(store, open, replyStore, readerStore) {
  const { randomBytes, generateKeyPairSync, sign, verify } =
    await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const hex = () => randomBytes(32).toString("hex");
  const options = {
    binding: open.binding,
    run: "1",
    expiresAt: Date.now() + 60000,
    commitment: hex(),
  };
  const sender = relay(store, options);
  const message = (challenge) =>
    Buffer.from(JSON.stringify(["kubecmdr/relay-test/v1", options, challenge]));
  const { readerEndpoint, writerEndpoint } =
    await import("./cla-private-link.mjs");
  const receive = readerEndpoint(options, readerStore.read, (pending) =>
    sign(null, message(pending.relay.challenge), privateKey),
  );
  const respond = replyWorker(
    replyStore,
    options,
    writerEndpoint(options, receive),
  );
  let prior = open;
  for (const round of [1, 2]) {
    const nonce = hex();
    prior = await sender.ask(prior, round, nonce, () => respond());
    const signature = Buffer.from(prior.relay.answer, "base64url");
    check(
      verify(null, message(nonce), publicKey, signature) &&
        !verify(null, message(hex()), publicKey, signature),
    );
  }
  return prior;
}
