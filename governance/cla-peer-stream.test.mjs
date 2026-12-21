import { Duplex } from "node:stream";
import { once } from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { servePair } from "./cla-peer-stream.mjs";

function frame(text) {
  const bytes = Buffer.from("  " + text);
  bytes.writeUInt16BE(bytes.length - 2);
  return bytes;
}
function fixture(
  ms = 5000,
  authenticate = async (token, scope, role) => {
    assert.equal(token, role);
    return { ...scope, role };
  },
) {
  function stream() {
    return new Duplex({
      read() {},
      write(bytes, _, done) {
        this.emit("sent", bytes);
        done();
      },
    });
  }
  const reader = stream(),
    merge = stream();
  const run = servePair(
    authenticate,
    { run: "7", expiresAt: Date.now() + ms },
    reader,
    merge,
  );
  function login() {
    reader.push(frame("reader").subarray(0, 1));
    reader.push(frame("reader").subarray(1));
    merge.push(frame("merge"));
  }
  async function failed() {
    await assert.rejects(run, { message: "CLA peer unavailable" });
    assert(reader.destroyed && merge.destroyed);
  }
  return { reader, merge, run, login, failed };
}
const digest = "a".repeat(64);
test("split and combined frames deliver exactly two paired replies", async () => {
  const { reader, merge, run, login } = fixture();
  login();
  const replies = [];
  reader.on("sent", (bytes) => {
    const value = bytes.subarray(2).toString();
    reader.push(frame(value + "." + "A".repeat(86)));
  });
  merge.on("sent", (bytes) => replies.push(bytes));
  const requests = [digest, "b".repeat(64), "c".repeat(64)];
  merge.push(Buffer.concat(requests.map(frame)));
  await run;
  assert.deepEqual(
    replies,
    requests.slice(0, 2).map((d) => frame(d + "." + "A".repeat(86))),
  );
  assert(reader.destroyed && merge.destroyed);
});
test("disconnect terminates outstanding reply and closes both peers", async () => {
  const { reader, merge, login, failed } = fixture();
  login();
  const sent = once(reader, "sent");
  merge.push(frame(digest));
  assert.deepEqual(await sent, [frame(digest)]);
  merge.destroy(Error("private failure"));
  await failed();
});
test("deadline includes stalled login and job authentication", async () => {
  const never = () => new Promise(() => {});
  const stalled = fixture(30, never);
  stalled.login();
  await stalled.failed();
  await fixture(30).failed();
});
test("invalid frame sizes, binary data and truncated login close the pair", async () => {
  for (const bytes of [
    Buffer.from([64, 1]),
    Buffer.from([0, 0]),
    Buffer.from([0, 1, 255]),
    Buffer.from([0, 2, 65]),
  ]) {
    const { reader, merge, failed } = fixture();
    merge.push(frame("merge"));
    reader.push(bytes);
    reader.push(null);
    await failed();
  }
});
test("a failed delivery never sends a second challenge", async () => {
  const { reader, merge, login, failed } = fixture();
  let sends = 0;
  reader.on("sent", () => {
    sends++;
  });
  merge._write = (_bytes, _, done) => done(Error("private failure"));
  login();
  merge.push(Buffer.concat([frame(digest), frame("b".repeat(64))]));
  reader.push(frame(digest + "." + "A".repeat(86)));
  await failed();
  assert.equal(sends, 1);
});
test("neither peer receives data when one identity fails", async () => {
  const { reader, merge, login, failed } = fixture(
    5000,
    async (_, scope, role) => {
      if (role === "merge") throw Error("private diagnostic");
      return { ...scope, role };
    },
  );
  let sends = 0;
  for (const stream of [reader, merge]) stream.on("sent", () => sends++);
  login();
  merge.push(frame(digest));
  await failed();
  assert.equal(sends, 0);
});
