import { test } from "node:test";
import assert from "node:assert/strict";
import { readerEndpoint, writerEndpoint } from "./cla-private-link.mjs";

function fixture() {
  const scope = {
    binding: "a".repeat(64),
    commitment: "b".repeat(64),
    run: "24",
    expiresAt: 60001,
  };
  const { binding, ...fields } = scope;
  const pending = (round) => ({
    binding,
    status: "open",
    decision: null,
    relay: {
      ...fields,
      round,
      challenge: String(round).repeat(64),
      answer: null,
    },
  });
  let time = 1,
    row = pending(1),
    calls = 0;
  const read = async () => structuredClone(row);
  const sign = async (p) => {
    calls++;
    return Buffer.alloc(64, p.relay.round);
  };
  return {
    scope,
    pending,
    read,
    sign,
    now: () => time,
    move: (v) => (row = v),
    tick: (v) => (time = v),
    count: () => calls,
  };
}
test("private link sends only the order digest and a correlated signature", async () => {
  const f = fixture();
  const reader = readerEndpoint(f.scope, f.read, f.sign, f.now);
  const writer = writerEndpoint(
    f.scope,
    async (request) => {
      assert.match(request, /^[a-f0-9]{64}$/);
      const response = await reader(request);
      assert.match(
        response,
        new RegExp("^" + request + "[.][A-Za-z0-9_-]{86}$"),
      );
      return response;
    },
    f.now,
  );
  for (const round of [1, 2]) {
    f.move(f.pending(round));
    assert.deepEqual(await writer(f.pending(round)), Buffer.alloc(64, round));
  }
  await assert.rejects(writer(f.pending(2)));
  assert.equal(f.count(), 2);
});
test("no retry after drift, withdrawal, malformed messages, expiry or lost reply", async () => {
  for (const fault of [
    "grant",
    "challenge",
    "run",
    "expiry",
    "withdraw",
    "lost",
    "oversize",
    "bad",
    "error",
    "skipped",
    "late",
  ]) {
    const f = fixture(),
      row = f.pending(1);
    const reader = readerEndpoint(
      f.scope,
      f.read,
      async (p) => {
        if (fault === "withdraw")
          f.move({ ...row, status: "suspended", relay: undefined });
        if (fault === "expiry") f.tick(f.scope.expiresAt);
        if (fault === "error") throw Error("private diagnostic");
        return f.sign(p);
      },
      f.now,
    );
    let sends = 0;
    const writer = writerEndpoint(
      f.scope,
      async (request) => {
        sends++;
        const result = await reader(
          fault === "oversize" ? request + " " : request,
        );
        if (fault === "lost") throw Error("private diagnostic");
        if (fault === "late") f.tick(f.scope.expiresAt);
        return fault === "bad" ? result + "!" : result;
      },
      f.now,
    );
    if (fault === "grant") row.binding = "c".repeat(64);
    if (fault === "challenge") row.relay.challenge = "c".repeat(64);
    if (fault === "run") row.relay.run = "25";
    if (fault === "skipped") row.relay.round = 2;
    await assert.rejects(writer(row), {
      message: "Private CLA exchange unavailable",
    });
    await assert.rejects(writer(f.pending(1)));
    assert.ok(sends <= 1);
    if (["grant", "challenge", "run", "oversize", "skipped"].includes(fault))
      assert.equal(f.count(), 0);
  }
});

test(
  "two isolated processes exchange only a digest and detached test signature",
  { timeout: 10000 },
  async (t) => {
    const { spawn } = await import("node:child_process");
    const { once } = await import("node:events");
    const { verify, createPublicKey } = await import("node:crypto");
    const f = fixture();
    // Only synthetic fixture values. The child has no inherited credentials.
    const program = `
 import {readerEndpoint} from "./governance/cla-private-link.mjs";
 import {generateKeyPairSync,sign} from "node:crypto";
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const rows=${JSON.stringify([f.pending(1), f.pending(2)])};
 const reader=readerEndpoint(${JSON.stringify(f.scope)},async()=>rows[0],
 r=>sign(null,Buffer.from(r.relay.challenge),privateKey),()=>1);
 process.on("message",async request=>{
 const response=await reader(request);
 rows.shift();
 process.send(response);
 if(!rows.length)process.disconnect();
 });
 process.send(publicKey.export({type:"spki",format:"pem"}));
 `;
    const child = spawn(
      process.execPath,
      ["--input-type=module", "-e", program],
      {
        cwd: new URL("../", import.meta.url),
        env: {},
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    t.after(() => {
      if (child.exitCode === null) child.kill();
    });
    const exited = once(child, "exit");
    const [publicKey] = await once(child, "message");
    const key = createPublicKey(publicKey);
    const writer = writerEndpoint(
      f.scope,
      async (request) => {
        const message = once(child, "message");
        child.send(request);
        return (await message)[0];
      },
      f.now,
    );
    for (const round of [1, 2]) {
      const row = f.pending(round);
      const bytes = await writer(row);
      assert.ok(verify(null, Buffer.from(row.relay.challenge), key, bytes));
      assert.equal(verify(null, Buffer.from("other"), key, bytes), false);
    }
    assert.equal((await exited)[0], 0);
  },
);

test("old replies, concurrent calls, replay and clock rollback cannot produce another signature", async () => {
  const f = fixture();
  const read = readerEndpoint(f.scope, f.read, f.sign, f.now);
  let first;
  const send = writerEndpoint(
    f.scope,
    async (digest) => {
      const reply = await read(digest);
      first ??= reply;
      return first;
    },
    f.now,
  );
  const request = send(f.pending(1));
  await assert.rejects(send(f.pending(1)));
  await request;
  f.move(f.pending(2));
  await assert.rejects(send(f.pending(2)));
  await assert.rejects(read(first.slice(0, 64)));
  assert.equal(f.count(), 2);
  const g = fixture();
  g.tick(20);
  const clock = writerEndpoint(
    g.scope,
    async (digest) => {
      g.tick(19);
      return digest + "." + Buffer.alloc(64).toString("base64url");
    },
    g.now,
  );
  await assert.rejects(clock(g.pending(1)));
});

test("the private reader rejects mixed credentials and unapproved runs before storage", async () => {
  const { privateReaderChannel } = await import("./cla-coordinator.mjs");
  const { scope } = fixture();
  const env = {
    GITHUB_JOB: "reader",
    GITHUB_RUN_ID: scope.run,
    GITHUB_RUN_ATTEMPT: "1",
    CLA_EXTERNAL_ENABLED: "true",
    CLA_COLLECTION_ENABLED: "true",
  };
  let reads = 0;
  const call = () => {
    reads++;
    throw Error("unexpected call");
  };
  for (const patch of [
    { GITHUB_JOB: "merge" },
    { GITHUB_RUN_ID: "25" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { CLA_EXTERNAL_ENABLED: "false" },
    { CLA_COLLECTION_ENABLED: "false" },
    { CLA_MERGE_APP_KEY: "mixed" },
    { CLA_HANDOFF_KEY: "mixed" },
    { CLA_ORDER_SESSION: "mixed" },
    { CLA_SEALED_SESSION: "mixed" },
    { POLICY_PRIVATE_KEY: "mixed" },
  ])
    assert.throws(() =>
      privateReaderChannel({ ...env, ...patch }, call, scope),
    );
  const receive = privateReaderChannel(env, call, {
    ...scope,
    expiresAt: Date.now() + 50000,
  });
  await assert.rejects(receive("4".repeat(64)), {
    message: "Private CLA exchange unavailable",
  });
  assert.equal(reads, 0);
});
