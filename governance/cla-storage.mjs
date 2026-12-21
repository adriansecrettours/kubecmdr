import { isDeepStrictEqual } from "node:util";
import { rehearseRelay, relayTransition } from "./cla-relay.mjs";
// Shared transport. Only the synthetic mode can delete objects.
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { decisionKey } from "./cla-custodian.mjs";
import { slot, suspendAuthorizations } from "./cla-order.mjs";
import {
  openLab,
  orderCredentials,
  rehearsalCredentials,
} from "./cla-order-session.mjs";
import { r2Store } from "./cla-r2.mjs";

function check(ok) {
  if (!ok) throw Error("CLA storage unavailable");
}

export async function withStorage(
  mode,
  env,
  work,
  run = promisify(execFile),
  report = () => {},
  lab,
) {
  const initializing = [
    "initial-read",
    "initial-create",
    "initial-verify",
  ].includes(mode);
  const withdrawing = mode === "withdrawal";
  const scoped = mode === "merge" || mode === "reply";
  const peer = mode === "relay-scoped";
  const exchange = peer || mode === "relay-reader" || mode === "relay-merge";
  const synthetic = mode === "rehearsal" || exchange;
  if (exchange)
    check(
      env.CLA_REHEARSAL_BUCKET === "kubecmdr-cla-rehearsal" &&
        typeof env.binding === "string" &&
        /^[0-9a-f]{64}$/.test(env.binding) &&
        !lab,
    );
  check(
    initializing ||
      withdrawing ||
      synthetic ||
      mode === "intake" ||
      mode === "reader" ||
      mode === "challenge" ||
      scoped,
  );
  const limited = peer ? openLab(env) : null;
  const session = scoped ? orderCredentials(env) : null;
  const dir = await mkdtemp(join(tmpdir(), "cla-test-"));
  const temporary = () => join(dir, randomBytes(16).toString("hex"));
  const prefix = synthetic
    ? "rehearsal/" +
      (exchange ? env.binding.slice(0, 32) : randomBytes(16).toString("hex")) +
      "/"
    : "";
  const created = new Map();
  let stage = "Verification failed.";
  let attemptedWrite = false;
  let uncertainWrite = false;
  const credentials = limited ??
    session ?? {
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    };
  // Use the runner's installed AWS CLI. Never install packages in the secret step.
  function readErrorCode(error) {
    if (
      error?.code !== 254 ||
      error.signal ||
      error.killed ||
      typeof error.stderr !== "string" ||
      error.stderr.length > 8192
    )
      return;
    try {
      const raw = error.stderr.trim();
      const value = JSON.parse(raw);
      // The CLI emits indented JSON. Round-trip to reject duplicate fields.
      if (
        typeof value?.Code === "string" &&
        typeof value.Message === "string" &&
        value.Message.length &&
        Object.keys(value).length === 2 &&
        JSON.stringify(value, null, 4) === raw
      )
        return value.Code;
    } catch {
      // Unrecognized diagnostics never prove absence.
    }
  }
  let client;
  let trial;
  class S3 {
    constructor({ endpoint }) {
      client = this;
      this.endpoint = endpoint;
    }
    async call(operation, Key, ...args) {
      if (peer)
        check(
          Key === "v1/order/" + env.binding &&
            (operation === "get-object" ||
              (operation === "put-object" && args[0] === "--if-match")) &&
            openLab(env).sessionToken === limited.sessionToken,
        );
      if (mode === "relay-reader")
        check(operation === "get-object" && Key === "v1/order/" + env.binding);
      if (mode === "challenge")
        check(operation === "get-object" && Key === "v1/order/current");
      if (initializing)
        check(
          Key === "v1/order/current" &&
            (operation === "get-object" ||
              (mode === "initial-create" &&
                operation === "put-object" &&
                args[0] === "--if-none-match" &&
                args[1] === "*")),
        );
      if (withdrawing)
        check(
          (Key === "v1/order/current" &&
            (operation === "get-object" ||
              (operation === "put-object" && args[0] === "--if-match"))) ||
            (/^v1\/withdrawn\/[a-f0-9]{64}$/.test(Key) &&
              (operation === "get-object" ||
                (operation === "put-object" &&
                  args[0] === "--if-none-match" &&
                  args[1] === "*"))),
        );
      if (scoped)
        check(
          Key === "v1/order/current" &&
            (operation === "get-object" ||
              (operation === "put-object" && args[0] === "--if-match")),
        );
      check(
        /^v1\/(acceptance|blocked)\/[a-f0-9]{64}$/.test(Key) ||
          (!synthetic && Key === "v1/order/current") ||
          (synthetic && /^v1\/order\/[a-f0-9]{64}$/.test(Key)) ||
          ((synthetic ||
            withdrawing ||
            (mode === "reader" && operation === "get-object")) &&
            /^v1\/(decisions|withdrawn)\/[a-f0-9]{64}$/.test(Key)),
      );
      check(
        operation === "get-object" ||
          (operation === "put-object" && mode !== "reader") ||
          (["head-object", "delete-object"].includes(operation) &&
            synthetic &&
            created.has(Key)),
      );
      if (session)
        check(orderCredentials(env).sessionToken === session.sessionToken);
      const auth =
        trial &&
        (operation === "get-object" ||
          (operation === "put-object" && args[0] === "--if-match"))
          ? trial
          : credentials;
      return run(
        "aws",
        [
          "s3api",
          operation,
          "--endpoint-url",
          this.endpoint,
          "--bucket",
          synthetic ? "kubecmdr-cla-rehearsal" : "kubecmdr-cla",
          "--key",
          prefix + Key,
          ...args,
        ],
        {
          timeout: 15000,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            AWS_REGION: "auto",
            AWS_CLI_ERROR_FORMAT:
              operation === "get-object" ||
              (operation === "put-object" && args.includes("--if-match"))
                ? "json"
                : "legacy",
            AWS_MAX_ATTEMPTS: "1",
            AWS_EC2_METADATA_DISABLED: "true",
            AWS_REQUEST_CHECKSUM_CALCULATION: "WHEN_REQUIRED",
            ...(auth.sessionToken
              ? { AWS_SESSION_TOKEN: auth.sessionToken }
              : {}),
            AWS_ACCESS_KEY_ID: auth.accessKeyId,
            AWS_SECRET_ACCESS_KEY: auth.secretAccessKey,
          },
        },
      );
    }
    async putObject({ Key, Body, IfNoneMatch }) {
      check(IfNoneMatch === "*");
      const file = temporary();
      await writeFile(file, Body, { mode: 0o600, flag: "wx" });
      try {
        attemptedWrite = true;
        const result = await this.call(
          "put-object",
          Key,
          "--if-none-match",
          "*",
          "--body",
          file,
        );
        if (synthetic) {
          const tag = JSON.parse(result.stdout).ETag;
          check(typeof tag === "string" && /^"[0-9a-f]{32}"$/.test(tag));
          created.set(Key, tag);
        }
        return { $metadata: { httpStatusCode: 200 } };
      } catch (error) {
        if (
          error.stderr?.includes(
            "(PreconditionFailed) when calling the PutObject",
          )
        )
          throw { $metadata: { httpStatusCode: 412 } };
        uncertainWrite = true;
        stage = error.stderr?.includes(
          "(AccessDenied) when calling the PutObject",
        )
          ? "Write denied."
          : "Write failed.";
        throw error;
      } finally {
        await rm(file, { force: true });
      }
    }
    async getObject({ Key }) {
      const file = temporary();
      try {
        await this.call("get-object", Key, "--range", "bytes=0-2048", file);
        const data = await readFile(file);
        return {
          ContentLength: data.length,
          Body: { transformToString: async () => data.toString() },
        };
      } catch (error) {
        const code = readErrorCode(error);
        if (code === "NoSuchKey")
          throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
        stage = [
          "AccessDenied",
          "SignatureDoesNotMatch",
          "InvalidAccessKeyId",
        ].includes(code)
          ? "Read denied."
          : "Read failed.";
        throw error;
      } finally {
        await rm(file, { force: true });
      }
    }
  }

  try {
    const store = r2Store({ S3, accountId: env.R2_ACCOUNT_ID, credentials });
    if (initializing) {
      const Key = "v1/order/current";
      const Body = JSON.stringify(
        slot({ binding: "0".repeat(64), status: "suspended", decision: null }),
      );
      async function present() {
        try {
          const row = await client.getObject({ Key });
          check(
            row.ContentLength === Body.length &&
              (await row.Body.transformToString()) === Body,
          );
          return true;
        } catch (error) {
          if (
            error.name === "NoSuchKey" &&
            error.$metadata?.httpStatusCode === 404
          )
            return false;
          throw error;
        }
      }
      const exists = await present();
      if (mode === "initial-read") {
        check((await present()) === exists);
        return exists ? "present" : "missing";
      }
      if (mode === "initial-create") {
        check(env.EXPECTED.split(":")[2] === (exists ? "present" : "missing"));
        if (!exists) await client.putObject({ Key, Body, IfNoneMatch: "*" });
      } else check(exists);
      check(await present());
      return;
    }
    const withdrawn = Symbol("withdrawn");
    async function marker(digest) {
      const path = temporary();
      try {
        await client.call(
          "get-object",
          "v1/withdrawn/" + digest,
          "--range",
          "bytes=0-0",
          path,
        );
      } catch (error) {
        if (readErrorCode(error) === "NoSuchKey") return;
        throw error;
      } finally {
        await rm(path, { force: true });
      }
      return withdrawn;
    }
    // Separate capability. Never expose a bucket listing or arbitrary key.
    async function decision(digest, afterRead) {
      check(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest));
      const path = temporary();
      try {
        if ((await marker(digest)) === withdrawn) {
          check(synthetic);
          return withdrawn;
        }
        await client.call(
          "get-object",
          "v1/decisions/" + digest,
          "--range",
          "bytes=0-262144",
          path,
        );
        const data = await readFile(path);
        check(data.length <= 262144);
        if (afterRead) await afterRead();
        if ((await marker(digest)) === withdrawn) {
          check(synthetic);
          return withdrawn;
        }
        return data;
      } catch {
        throw Error("CLA storage unavailable");
      } finally {
        await rm(path, { force: true });
      }
    }
    // One fixed production object. Only rehearsal can create slots. The merge adapter can
    // advance the two relay rounds and consume one open grant. Each operation has its own observed versions.
    function orderStore(Key, replyOnly = mode === "reply") {
      const tags = new Map();
      async function read(receipt) {
        const file = temporary();
        try {
          const reply = await client.call(
            "get-object",
            Key,
            "--range",
            "bytes=0-2048",
            file,
          );
          const tag = JSON.parse(reply.stdout).ETag;
          const raw = await readFile(file, "utf8");
          check(
            typeof tag === "string" &&
              /^"[0-9a-f]{32}"$/.test(tag) &&
              (peer ||
              mode === "relay-reader" ||
              (mode === "relay-merge" && receipt)
                ? !tags.has(raw) || tags.get(raw) === tag
                : !synthetic || tag === created.get(Key)) &&
              Buffer.byteLength(raw) < 2048,
          );
          const row = slot(JSON.parse(raw));
          check(JSON.stringify(row) === raw);
          if (mode === "relay-merge" && receipt) {
            check(
              row.binding === env.binding &&
                row.relay?.round === 2 &&
                row.relay.answer !== null &&
                row.relay.run === env.GITHUB_RUN_ID &&
                row.relay.expiresAt > Date.now() &&
                receipt ===
                  tag.slice(1, -1) +
                    "." +
                    createHash("sha256").update(raw).digest("hex"),
            );
            created.set(Key, tag);
          }
          tags.set(raw, tag);
          return row;
        } finally {
          await rm(file, { force: true });
        }
      }
      async function replace(previous, next) {
        const tag = tags.get(JSON.stringify(previous));
        if (replyOnly) {
          check(
            slot(previous).relay?.answer === null &&
              relayTransition(previous, slot(next)),
          );
          tags.delete(JSON.stringify(previous));
        } else if (peer) {
          check(
            slot(next).relay?.answer === null &&
              relayTransition(slot(previous), next),
          );
          tags.delete(JSON.stringify(previous));
        } else if (scoped) {
          check(
            slot(previous).status === "open" &&
              (slot(next).status === "consumed"
                ? !previous.relay ||
                  (previous.relay.round === 2 && previous.relay.answer !== null)
                : next.relay?.answer === null &&
                  relayTransition(previous, next)),
          );
          tags.delete(JSON.stringify(previous));
        }
        check(
          tag &&
            next.binding === previous.binding &&
            (synthetic ||
              scoped ||
              ((mode === "intake" || withdrawing) &&
                next.status === "suspended" &&
                next.decision === previous.decision)),
        );
        const file = temporary();
        await writeFile(file, JSON.stringify(next), {
          mode: 0o600,
          flag: "wx",
        });
        try {
          const reply = await client.call(
            "put-object",
            Key,
            "--if-match",
            tag,
            "--body",
            file,
          );
          const updated = JSON.parse(reply.stdout).ETag;
          check(
            typeof updated === "string" &&
              /^"[0-9a-f]{32}"$/.test(updated) &&
              updated !== tag,
          );
          if (synthetic) created.set(Key, updated);
          return true;
        } catch (error) {
          if (readErrorCode(error) === "PreconditionFailed") return false;
          uncertainWrite = true;
          throw error;
        } finally {
          await rm(file, { force: true });
        }
      }

      return { read, replace };
    }
    const current = () => orderStore("v1/order/current");
    async function requireOpen(order, binding, pending) {
      const row = await order.read();
      check(
        row.binding === binding &&
          (pending === undefined || isDeepStrictEqual(row, pending)) &&
          row.status === "open" &&
          !/^0+$/.test(binding),
      );
      return true;
    }
    async function withdraw(order, mark) {
      const before = await suspendAuthorizations(order);
      try {
        await mark();
      } finally {
        // An operator must not reopen during a withdrawal.
        const after = await suspendAuthorizations(order);
        check(
          before.binding === after.binding &&
            before.decision === after.decision,
        );
      }
    }
    async function withdrawDecision(order, target, policy) {
      const Key = "v1/withdrawn/" + decisionKey(target, policy);
      const Body = '{"withdrawn":true}';
      await withdraw(order, async () => {
        const confirmed = async () => {
          const row = await client.getObject({ Key });
          check(
            row.ContentLength === Body.length &&
              (await row.Body.transformToString()) === Body,
          );
        };
        try {
          await confirmed();
          return;
        } catch (error) {
          if (
            error.name !== "NoSuchKey" ||
            error.$metadata?.httpStatusCode !== 404
          )
            throw error;
        }
        await client.putObject({ Key, Body, IfNoneMatch: "*" });
        await confirmed();
      });
    }
    if (peer) {
      const Key = "v1/order/" + env.binding;
      return await work(orderStore(Key), orderStore(Key, true), () =>
        created.get(Key).slice(1, -1),
      );
    }
    if (mode === "relay-reader") {
      const Key = "v1/order/" + env.binding;
      trial = rehearsalCredentials(env, prefix + Key);
      return await work(orderStore(Key).read);
    }
    if (withdrawing)
      return await work((target, policy) =>
        withdrawDecision(current(), target, policy),
      );
    if (mode === "challenge") return await work(current().read);
    if (scoped) return await work(current());
    if (mode === "reader")
      return await work(
        { lookup: store.lookup },
        (digest) => decision(digest),
        (binding, pending) => requireOpen(current(), binding, pending),
      );
    if (!synthetic)
      return await work({
        ...store,
        async invalidate(key) {
          check(
            typeof key === "string" &&
              /^1493706001\/[1-9]\d{0,15}$/.test(key) &&
              Number.isSafeInteger(Number(key.split("/")[1])),
          );
          await withdraw(current(), () => store.invalidate(key));
        },
      });
    let clean = true;
    let passed = false;
    try {
      if (!exchange) {
        await work(store);
        check(created.size === 2);
      }
      stage = "Decision test failed.";
      const target = {
        repoId: 1493706001,
        sourceRepoId: 123,
        prNumber: 1,
        headSha: "a".repeat(40),
        baseSha: "b".repeat(40),
      };
      const policy = {
        revision: randomBytes(32).toString("hex"),
        privacy: randomBytes(32).toString("hex"),
      };
      const digest = decisionKey(target, policy);
      const body = JSON.stringify({ synthetic: true, digest });
      await client.putObject({
        Key: "v1/decisions/" + digest,
        Body: body,
        IfNoneMatch: "*",
      });
      const initial = await decision(digest);
      check(Buffer.isBuffer(initial) && initial.equals(Buffer.from(body)));
      stage = "Order test failed.";
      let other;
      for (const withdrawalFirst of exchange ? [true] : [true, false]) {
        const binding = exchange
          ? env.binding
          : randomBytes(32).toString("hex");
        const Key = "v1/order/" + binding;
        const open = { binding, status: "open", decision: null };
        await client.putObject({
          Key,
          Body: JSON.stringify(open),
          IfNoneMatch: "*",
        });
        if (withdrawalFirst) other = Key;
        else {
          stage = "Session setup failed.";
          trial = rehearsalCredentials(env, prefix + Key);
        }
        const consumed = {
          ...open,
          status: "consumed",
          decision: lab?.decision(binding) ?? randomBytes(32).toString("hex"),
        };
        const suspended = { ...open, status: "suspended" };
        const { read, replace } = orderStore(Key);
        check(JSON.stringify(await read()) === JSON.stringify(open));
        if (trial) {
          stage = "Session isolation failed.";
          const file = temporary();
          try {
            await client.call(
              "get-object",
              other,
              "--range",
              "bytes=0-2048",
              file,
            );
            check(false);
          } catch (error) {
            check(readErrorCode(error) === "AccessDenied");
          } finally {
            await rm(file, { force: true });
          }
          stage = "Order test failed.";
        }
        await lab?.ready();
        let candidate = open;
        if (exchange) {
          stage = "Authenticated rounds failed.";
          trial = rehearsalCredentials(env, prefix + Key);
          const receipt = await work({ read, replace }, orderStore(Key, true));
          candidate = await read(receipt);
          check(
            candidate.relay?.round === 2 &&
              candidate.relay.answer !== null &&
              candidate.relay.expiresAt > Date.now(),
          );
          trial = undefined;
          stage = "Final withdrawal failed.";
        }
        if (withdrawalFirst) {
          const order = { read, replace };
          await requireOpen(order, binding);
          // Suspend a real synthetic slot between the decision download
          // and the final marker check. The stale grant must lose.
          const during = await decision(digest, () =>
            withdrawDecision(order, target, policy),
          );
          check(during === withdrawn && created.size === (exchange ? 3 : 5));
          // Repeating a withdrawal must verify the same bytes without another write.
          await withdrawDecision(order, target, policy);
          check((await decision(digest)) === withdrawn);
        }
        const currentRow = trial
          ? await rehearseRelay(
              { read, replace },
              open,
              orderStore(Key, true),
              { read: orderStore(Key).read },
            )
          : candidate;
        const granted = await replace(currentRow, consumed);
        check(granted === !withdrawalFirst);
        // Reject a competing writer using the original version before dispatch.
        if (granted) check((await replace(open, suspended)) === false);
        const winner = granted ? consumed : suspended;
        check(JSON.stringify(await read()) === JSON.stringify(winner));
        if (lab && granted) {
          await lab.ready();
          check(JSON.stringify(await read()) === JSON.stringify(consumed));
          const results = await Promise.allSettled([
            lab.submit(),
            suspendAuthorizations({ read, replace }),
          ]);
          check(results.every((r) => r.status === "fulfilled"));
        } else await suspendAuthorizations({ read, replace });
        check(
          JSON.stringify(await read()) ===
            JSON.stringify({ ...winner, status: "suspended" }),
        );
      }
      check(created.size === (exchange ? 3 : 6));
      passed = true;
    } finally {
      trial = undefined;
      const failure = passed ? "Cleanup failed." : stage;
      const absent = new Set();
      for (const [Key, tag] of created) {
        const protectedKey = Key.replace("/withdrawn/", "/decisions/").replace(
          "/blocked/",
          "/acceptance/",
        );
        if (protectedKey !== Key && !absent.has(protectedKey)) {
          clean = false;
          continue;
        }
        try {
          // A separate read catches substitution even if the storage service
          // ignores conditional deletes. Keep other writers paused throughout.
          const current = await client.call("head-object", Key);
          check(JSON.parse(current.stdout).ETag === tag);
          await client.call("delete-object", Key, "--if-match", tag);
        } catch {
          clean = false;
          continue;
        }
        try {
          await client.getObject({ Key });
          clean = false;
        } catch (error) {
          if (error.name !== "NoSuchKey") clean = false;
          else absent.add(Key);
        }
      }
      if (!passed || !clean || uncertainWrite) {
        const confirmed = clean && !uncertainWrite && created.size > 0;
        report(
          failure +
            (!attemptedWrite
              ? " No write attempted."
              : confirmed
                ? " Created objects verified absent."
                : " Cleanup unconfirmed."),
        );
      }
    }

    check(passed && clean && !uncertainWrite);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
