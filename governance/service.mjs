import { createServer } from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { refresh } from "./app.mjs";
import { matches, id } from "./github.mjs";
import {
  installation,
  request,
  requireEvidence as verify,
  validate,
} from "./installation.mjs";
import { productionClient } from "./evidence.mjs";
import { openAI } from "./openai.mjs";

export function ledger(path) {
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS deliveries (fingerprint TEXT PRIMARY KEY, pending INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS calls (day TEXT PRIMARY KEY, n INTEGER NOT NULL)",
  );
  return {
    enqueue(fingerprint) {
      return (
        db
          .prepare("INSERT OR IGNORE INTO deliveries VALUES (?,1)")
          .run(fingerprint).changes === 1
      );
    },
    cursor() {
      return db
        .prepare("SELECT max(rowid) AS last FROM deliveries WHERE pending=1")
        .get().last;
    },
    complete(cursor) {
      db.prepare("UPDATE deliveries SET pending=0 WHERE rowid<=?").run(cursor);
    },
    reserve(limit) {
      verify(id(limit));
      const day = new Date().toISOString().slice(0, 10);
      verify(
        db
          .prepare(
            "INSERT INTO calls VALUES (?,1) ON CONFLICT(day) DO UPDATE SET n=n+1 WHERE n<?",
          )
          .run(day, limit).changes === 1,
      );
    },
    close: () => db.close(),
  };
}

export function accept(raw, signature, config, secret, queue) {
  verify(
    Buffer.isBuffer(raw) &&
      raw.length <= 2_000_000 &&
      typeof signature === "string" &&
      /^sha256=[a-f0-9]{64}$/.test(signature) &&
      secret.length >= 32,
  );
  const mac = createHmac("sha256", secret).update(raw).digest();
  verify(timingSafeEqual(mac, Buffer.from(signature.slice(7), "hex")));
  const body = JSON.parse(raw);
  verify(
    body.installation?.id === config.installationId &&
      body.repository?.id === config.repoId &&
      body.repository.owner.id === config.organizationId,
  );
  if (
    body.check_run?.app?.id === config.appId ||
    body.check_suite?.app?.id === config.appId
  )
    return false;
  return queue.enqueue(mac.toString("hex"));
}

export function provider(config, queue, key, send = fetch) {
  verify(
    config.providerEnabled === true &&
      typeof key === "string" &&
      key.length > 0 &&
      typeof config.model === "string" &&
      config.model.trim() &&
      id(config.maxDailyRequests) &&
      id(config.maxOutputTokens),
  );
  return openAI({
    enabled: true,
    model: config.model,
    responses: {
      async create(input) {
        queue.reserve(config.maxDailyRequests);
        return request(
          "https://api.openai.com/v1/responses",
          key,
          "POST",
          { ...input, max_output_tokens: config.maxOutputTokens },
          send,
        );
      },
    },
  });
}

function privateFile(path) {
  verify(typeof path === "string" && path.startsWith("/"));
  return readFileSync(path, "utf8").trim();
}
export function start(config) {
  validate(config);
  verify(
    config.activation === true &&
      config.providerEnabled === true &&
      id(config.maxBytes) &&
      config.maxBytes <= 1_000_000 &&
      config.database.startsWith("/") &&
      id(config.port) &&
      config.port < 65536,
  );
  const secret = privateFile(config.secretFile),
    key = privateFile(config.keyFile);
  verify(secret.length >= 32);
  const queue = ledger(config.database);
  const review = provider(config, queue, privateFile(config.providerKeyFile));
  function declaration(rev) {
    const approvals = JSON.parse(privateFile(config.approvalsFile)).filter(
      (x) => matches(rev, x),
    );
    if (
      approvals.length !== 1 ||
      !id(approvals[0].expiresAt) ||
      approvals[0].expiresAt <= Date.now()
    )
      return null;
    return approvals[0];
  }
  let timer,
    epoch = 0;
  // A new sweep may revoke a pending review while the provider is still working.
  async function sweep() {
    const mine = ++epoch;
    const cursor = queue.cursor();
    try {
      const api = await installation(config, key);
      if (mine !== epoch) return;
      const client = productionClient(api, config, declaration, (rev, diff) => {
        const approval = declaration(rev);
        verify(
          mine === epoch &&
            approval?.disclosure === true &&
            approval.digest === diff.digest &&
            approval.maintainerId === config.maintainerId,
        );
        return review(rev, diff);
      });
      const publish = client.publish;
      client.publish = async (check) => {
        if (check.conclusion === "success")
          verify(mine === epoch && declaration(check)?.disclosure === true);
        return publish(check);
      };
      await refresh(config.repoId, client);
      if (mine === epoch && cursor !== null) queue.complete(cursor);
    } catch {
      console.error(
        "Policy sweep incomplete. Freeze merges and verify invalidations.",
      );
    }
  }
  const server = createServer(async (req, res) => {
    try {
      verify(req.method === "POST" && req.url === "/github");
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        verify(size <= 2_000_000);
        chunks.push(chunk);
      }
      if (
        accept(
          Buffer.concat(chunks),
          req.headers["x-hub-signature-256"],
          config,
          secret,
          queue,
        )
      ) {
        epoch++;
        if (!timer)
          timer = setTimeout(() => {
            timer = null;
            void sweep();
          }, 500);
      }
      res.writeHead(202).end();
    } catch {
      res.writeHead(400).end();
    }
  });
  server.requestTimeout = 15000;
  server.listen(config.port, "127.0.0.1", () => {
    void sweep();
    const interval = setInterval(sweep, 120000);
    server.once("close", () => {
      clearInterval(interval);
      clearTimeout(timer);
      queue.close();
    });
  });
  return server;
}
if (import.meta.main) {
  process.umask(0o077);
  start(JSON.parse(privateFile(process.argv[2])));
}
