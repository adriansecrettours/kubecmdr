import { createHash } from "node:crypto";
import { slot } from "./cla-order.mjs";
import { id } from "./github.mjs";

// The carrier must independently authenticate both endpoints. Correlation
// prevents message mix-ups. Only the merge verifier authenticates the signature.
function check(ok) {
  if (!ok) throw Error("Private CLA exchange unavailable");
}
function endpoint({ binding, run, commitment, expiresAt }, work, now) {
  let ready = true,
    round = 1,
    last = 0,
    previous;
  function current() {
    const time = now();
    check(
      id(time) &&
        id(expiresAt) &&
        last <= time &&
        time < expiresAt &&
        expiresAt - time <= 60000,
    );
    last = time;
  }
  return async (input) => {
    check(ready);
    ready = false;
    try {
      current();
      let nonce;
      function digest(value) {
        current();
        const row = slot(value),
          r = row.relay;
        check(
          row.binding === binding &&
            r?.answer === null &&
            r.run === run &&
            r.commitment === commitment &&
            r.expiresAt === expiresAt &&
            r.round === round &&
            r.challenge !== previous,
        );
        nonce = r.challenge;
        return createHash("sha256")
          .update(
            JSON.stringify([
              "kubecmdr/cla/private-reply/v1",
              run,
              binding,
              commitment,
              expiresAt,
              round,
              nonce,
            ]),
          )
          .digest("hex");
      }
      const result = await work(input, digest);
      current();
      previous = nonce;
      ready = ++round === 2;
      return result;
    } catch {
      throw Error("Private CLA exchange unavailable");
    }
  };
}

export function readerEndpoint(scope, read, sign, now = Date.now) {
  return endpoint(
    scope,
    async (request, digest) => {
      check(typeof request === "string" && /^[a-f0-9]{64}$/.test(request));
      const pending = slot(await read());
      check(digest(pending) === request);
      const signature = await sign(pending);
      check(
        Buffer.isBuffer(signature) &&
          signature.length === 64 &&
          digest(await read()) === request,
      );
      return request + "." + signature.toString("base64url");
    },
    now,
  );
}

export function writerEndpoint(scope, exchange, now = Date.now) {
  return endpoint(
    scope,
    async (pending, digest) => {
      const request = digest(pending);
      const response = await exchange(request);
      check(
        typeof response === "string" &&
          response.length === 151 &&
          response.startsWith(request + "."),
      );
      const encoded = response.slice(65);
      const bytes = Buffer.from(encoded, "base64url");
      check(bytes.length === 64 && bytes.toString("base64url") === encoded);
      return bytes;
    },
    now,
  );
}
