import { DurableObject } from "cloudflare:workers";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { connectPeers } from "./cla-peer.mjs";
import { reservations } from "./cla-reservation.mjs";

function check(ok) {
  if (!ok) throw Error("Unavailable");
}
function pin(env) {
  const [run, base, reader, merge, end, intake, ...extra] = env.PIN.split(",");
  const until = Number(end);
  check(
    !extra.length &&
      (intake === undefined ||
        (/^[1-9]\d{0,15}$/.test(intake) &&
          intake !== merge &&
          intake !== reader)) &&
      [run, reader, merge].every((x) => /^[1-9]\d{0,15}$/.test(x)) &&
      reader !== merge &&
      /^[a-f0-9]{40}$/.test(base) &&
      Number.isSafeInteger(until) &&
      until > Date.now() &&
      until - Date.now() <= 900000,
  );
  return { run, base, reader, merge, until, intake };
}
const deny = () => new Response(null, { status: 404 });
export default {
  async fetch(req, env) {
    try {
      const { run, intake } = pin(env);
      const url = new URL(req.url);
      check(
        req.method === "GET" &&
          url.protocol === "https:" &&
          !url.search &&
          (/^\/(reader|merge)$/.test(url.pathname) ||
            (intake && url.pathname === "/intake")) &&
          req.headers.get("Upgrade")?.toLowerCase() === "websocket" &&
          !req.headers.has("Origin"),
      );
      return await env.PAIRS.getByName(run).fetch(req);
    } catch {
      return deny();
    }
  },
};

export function pairClass(authenticator, exchangeKey) {
  return class extends DurableObject {
    constructor(ctx, env) {
      super(ctx, env);
      this.pin = pin(env);
      this.trio = Boolean(exchangeKey && this.pin.intake);
      this.claim = reservations((sql, ...args) =>
        ctx.storage.sql.exec(sql, ...args).toArray(),
      );
      this.peers = {};
    }
    async fetch(req) {
      const role = new URL(req.url).pathname.slice(1);
      if (
        !["reader", "merge"].includes(role) &&
        !(role === "intake" && this.pin.intake)
      )
        return deny();
      const [client, socket] = Object.values(new WebSocketPair());
      socket.accept();
      let first = true;
      const timer = setTimeout(() => socket.close(1008), 8000);
      const close = () => {
        clearTimeout(timer);
        if (this.peers[role] === socket) this.stop();
        else if (socket.readyState === 1) socket.close(1008);
      };
      socket.addEventListener("close", close);
      socket.addEventListener("error", close);
      socket.addEventListener("message", async ({ data }) => {
        try {
          check(typeof data === "string" && socket.readyState === 1);
          if (first) {
            first = false;
            const scope = {
              ...this.pin,
              expiresAt: Math.min(this.pin.until, Date.now() + 60000),
            };
            let duplicate = false;
            const authenticate = authenticator(
              { createRemoteJWKSet, jwtVerify },
              (run, role) => {
                duplicate = !this.claim(run, role);
                return !duplicate;
              },
            );
            try {
              await authenticate(data, scope, role);
            } catch {
              if (duplicate) socket.send("reserved");
              return close();
            }
            clearTimeout(timer);
            check(!this.closed && socket.readyState === 1 && !this.peers[role]);
            this.peers[role] = socket;
            if (!this.scope) {
              this.scope = scope;
              this.timer = setTimeout(
                () => this.stop(),
                scope.expiresAt - Date.now(),
              );
            }
            if (
              this.peers.reader &&
              this.peers.merge &&
              (!this.pin.intake || this.peers.intake)
            )
              await this.start();
            return;
          }
          check(
            this.peers[role] === socket &&
              Date.now() < this.scope.expiresAt &&
              !this.closed,
          );
          await this.message(role, data);
        } catch {
          close();
        }
      });
      return new Response(null, { status: 101, webSocket: client });
    }
    stop() {
      this.closed = true;
      clearTimeout(this.timer);
      this.pending?.reject(Error("Closed"));
      this.pending = null;
      for (const socket of Object.values(this.peers))
        if (socket.readyState === 1) socket.close(1000);
    }
    async start() {
      const { reader, merge } = this.peers;
      // Only sockets already reserved by the authenticated job may pair.
      this.exchange = await connectPeers(
        async (socket, scope, role) => {
          check(this.peers[role] === socket && socket.readyState === 1);
          return { role, run: scope.run, expiresAt: scope.expiresAt };
        },
        this.scope,
        {
          token: reader,
          request: (digest) =>
            new Promise((resolve, reject) => {
              this.pending = { resolve, reject };
              reader.send(digest);
            }),
        },
        { token: merge },
      );
      if (this.pin.intake && !this.trio) {
        this.phase = "handoff";
        this.peers.intake.send("ready");
        return;
      }
      this.phase = exchangeKey ? "key" : "request";
      if (!exchangeKey) merge.send(String(this.scope.expiresAt));
      reader.send(String(this.scope.expiresAt));
    }
    async message(role, data) {
      if (this.phase === "handoff") {
        check(role === "intake" && /^[A-Za-z0-9_-]{80,1024}$/.test(data));
        this.phase = "request";
        if (this.trio) {
          check(data.length <= 960);
          this.peers.merge.send(this.greeting + "." + data);
          return;
        }
        this.peers.merge.send(data);
        const intake = this.peers.intake;
        delete this.peers.intake;
        intake.send("delivered");
        intake.close(1000);
      } else if (this.phase === "key") {
        check(role === "reader" && /^[A-Za-z0-9_-]{43}$/.test(data));
        this.phase = this.trio ? "handoff" : "request";
        this.greeting = this.scope.expiresAt + "." + data;
        (this.trio ? this.peers.intake : this.peers.merge).send(this.greeting);
      } else if (this.phase === "receipt") {
        check(role === "merge" && /^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(data));
        this.peers.intake.send(data);
        this.peers.reader.send("complete");
        this.peers.merge.send("complete");
        this.stop();
      } else if (this.phase === "request") {
        check(role === "merge");
        this.phase = "answer";
        const reply = await this.exchange(data);
        check(!this.closed);
        this.peers.merge.send(reply);
        if (this.second && this.trio) this.phase = "receipt";
        else if (this.second) this.stop();
        else {
          this.second = true;
          this.phase = "request";
        }
      } else {
        check(this.phase === "answer" && role === "reader" && this.pending);
        this.phase = "sending";
        this.pending.resolve(data);
        this.pending = null;
      }
    }
  };
}
