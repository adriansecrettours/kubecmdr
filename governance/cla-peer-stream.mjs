import { once } from "node:events";
import { connectPeers } from "./cla-peer.mjs";

// The host owns TLS, routing and reservation storage. These are dedicated
// binary streams, never shared across attempts or multiplexed with logs.
export async function servePair(authenticate, expected, reader, merge) {
  const scope = Object.freeze({ ...expected });
  const abort = new AbortController();
  const stop = () => abort.abort();
  let last = Date.now(),
    timer;
  function check() {
    const now = Date.now();
    if (
      abort.signal.aborted ||
      now < last ||
      !Number.isSafeInteger(scope.expiresAt) ||
      scope.expiresAt <= now ||
      scope.expiresAt - now > 60000
    )
      throw Error();
    last = now;
  }
  async function take(stream, n) {
    for (;;) {
      check();
      const bytes = stream.read(n);
      if (bytes !== null) {
        if (!Buffer.isBuffer(bytes) || bytes.length !== n) throw Error();
        return bytes;
      }
      await once(stream, "readable", { signal: abort.signal });
    }
  }
  async function receive(stream, max) {
    const n = (await take(stream, 2)).readUInt16BE();
    if (n < 1 || n > max) throw Error();
    const bytes = await take(stream, n);
    if (bytes.some((b) => b < 33 || b > 126)) throw Error();
    return bytes.toString("ascii");
  }
  function send(stream, text) {
    check();
    const frame = Buffer.alloc(2 + text.length);
    frame.writeUInt16BE(text.length);
    frame.write(text, 2, "ascii");
    return new Promise((resolve, reject) =>
      stream.write(frame, (err) => (err ? reject(err) : resolve())),
    );
  }
  async function run() {
    const [readerToken, mergeToken] = await Promise.all([
      receive(reader, 16384),
      receive(merge, 16384),
    ]);
    check();
    const exchange = await connectPeers(
      authenticate,
      scope,
      {
        token: readerToken,
        async request(digest) {
          await send(reader, digest);
          return receive(reader, 151);
        },
      },
      { token: mergeToken },
    );
    for (let round = 0; round < 2; round++) {
      const digest = await receive(merge, 64);
      check();
      const reply = await exchange(digest);
      await send(merge, reply);
    }
    check();
  }
  try {
    check();
    if (reader === merge) throw Error();
    for (const socket of [reader, merge]) {
      if (
        !socket.readable ||
        !socket.writable ||
        socket.readableObjectMode ||
        socket.readableEncoding
      )
        throw Error();
      for (const event of ["error", "end", "close", "finish"])
        socket.once(event, stop);
    }
    timer = setTimeout(stop, scope.expiresAt - last);
    await Promise.race([
      once(abort.signal, "abort").then(() => {
        throw Error();
      }),
      run(),
    ]);
  } catch {
    throw Error("CLA peer unavailable");
  } finally {
    clearTimeout(timer);
    stop();
    reader.destroy();
    merge.destroy();
  }
}
