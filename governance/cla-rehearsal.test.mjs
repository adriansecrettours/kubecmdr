import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { rehearse } from "./cla-rehearsal.mjs";

const env = {
  CLA_REHEARSAL_BUCKET: "kubecmdr-cla-rehearsal",
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_REF: "refs/heads/main",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_ACTOR_ID: "152498",
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_ACCESS_KEY_ID: "b".repeat(32),
  R2_SECRET_ACCESS_KEY: "c".repeat(64),
};

function etag(body) {
  return (
    '"' + createHash("sha256").update(body).digest("hex").slice(0, 32) + '"'
  );
}
function fixture() {
  const objects = new Map();
  const calls = [];
  async function run(cmd, args, options) {
    const [, op] = args;
    const key = args[args.indexOf("--key") + 1];
    calls.push([op, key]);
    assert.equal(cmd, "aws");
    assert.match(
      key,
      /^rehearsal\/[0-9a-f]{32}\/v1\/(acceptance|blocked|decisions|withdrawn|order)\/[a-f0-9]{64}$/,
    );
    assert.equal(args.includes(env.R2_SECRET_ACCESS_KEY), false);
    if (options.env.AWS_SESSION_TOKEN) {
      assert.notEqual(
        options.env.AWS_SECRET_ACCESS_KEY,
        env.R2_SECRET_ACCESS_KEY,
      );
      const jwt = Buffer.from(options.env.AWS_SESSION_TOKEN, "base64")
        .toString()
        .slice(4);
      const claims = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url"));
      assert.equal(claims.bucket, "kubecmdr-cla-rehearsal");
      assert.deepEqual(claims.actions, ["GetObject", "PutObject"]);
      assert.equal(claims.exp - claims.iat, 300);
      assert.equal(claims.paths.objectPaths.length, 1);
      assert.deepEqual(claims.paths.prefixPaths, []);
      if (claims.paths.objectPaths[0] !== key) {
        assert.equal(op, "get-object");
        assert.ok(objects.has(key));
        throw {
          code: 254,
          stderr: JSON.stringify(
            { Code: "AccessDenied", Message: "Forbidden" },
            null,
            4,
          ),
        };
      }
    } else
      assert.equal(options.env.AWS_SECRET_ACCESS_KEY, env.R2_SECRET_ACCESS_KEY);
    assert.equal(args[args.indexOf("--bucket") + 1], "kubecmdr-cla-rehearsal");
    assert.equal(
      args[args.indexOf("--endpoint-url") + 1],
      "https://" + env.R2_ACCOUNT_ID + ".eu.r2.cloudflarestorage.com",
    );
    if (op === "put-object") {
      if (args.includes("--if-match")) {
        assert.match(key, /\/order\//);
        assert.equal(options.env.AWS_CLI_ERROR_FORMAT, "json");
        if (args[args.indexOf("--if-match") + 1] !== etag(objects.get(key)))
          throw {
            code: 254,
            stderr: JSON.stringify(
              { Code: "PreconditionFailed", Message: "Conflict" },
              null,
              4,
            ),
          };
        objects.set(
          key,
          await readFile(args[args.indexOf("--body") + 1], "utf8"),
        );
        return { stdout: JSON.stringify({ ETag: etag(objects.get(key)) }) };
      }
      assert.equal(args[args.indexOf("--if-none-match") + 1], "*");
      if (objects.has(key))
        throw {
          stderr:
            "An error occurred (PreconditionFailed) when calling the PutObject operation",
        };
      objects.set(
        key,
        await readFile(args[args.indexOf("--body") + 1], "utf8"),
      );
      return { stdout: JSON.stringify({ ETag: etag(objects.get(key)) }) };
    } else if (op === "get-object") {
      if (!objects.has(key))
        throw {
          code: 254,
          stderr: JSON.stringify(
            { Code: "NoSuchKey", Message: "The specified key does not exist." },
            null,
            4,
          ),
        };
      await writeFile(args.at(-1), objects.get(key));
      return { stdout: JSON.stringify({ ETag: etag(objects.get(key)) }) };
    } else if (op === "head-object") {
      return { stdout: JSON.stringify({ ETag: etag(objects.get(key)) }) };
    } else {
      assert.equal(op, "delete-object");
      assert.ok(args.includes("--if-match"));
      assert.equal(
        args[args.indexOf("--if-match") + 1],
        etag(objects.get(key)),
      );
      assert.equal(objects.delete(key), true);
    }
  }
  return { objects, calls, run };
}
test("R2 rehearsal removes only its six created objects and checks absence", async () => {
  const { objects, calls, run } = fixture();
  await rehearse(env, run);
  assert.equal(objects.size, 0);
  assert.equal(calls.filter(([op]) => op === "delete-object").length, 6);
  assert.equal(calls.at(-1)[0], "get-object");
});
test("reject non-main, automatic, repeated and unauthorized runs before access", async () => {
  const { calls, run } = fixture();
  await assert.rejects(
    rehearse({ ...env, CLA_REHEARSAL_BUCKET: "kubecmdr-cla" }, run),
  );
  for (const k of Object.keys(env))
    await assert.rejects(rehearse({ ...env, [k]: "" }, run));
  assert.equal(calls.length, 0);
});
test("cleanup on read failure and suppress provider diagnostics", async () => {
  const { objects, run } = fixture();
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      if (objects.size && args[1] === "get-object") throw Error("private");
      return run(cmd, args, opts);
    }),
    { message: "R2 rehearsal failed" },
  );
  assert.equal(objects.size, 0);
});

test("do not remove a preexisting object when the first create collides", async () => {
  const { calls, run } = fixture();
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      if (args[1] === "put-object")
        throw {
          stderr:
            "An error occurred (PreconditionFailed) when calling the PutObject operation",
        };
      return run(cmd, args, opts);
    }),
  );
  assert.ok(!calls.some(([op]) => op === "delete-object"));
});
test("keep the matching block on failed deletion and clean the unrelated pair", async () => {
  const { objects, run } = fixture();
  let attempts = 0;
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      if (args[1] === "delete-object" && ++attempts === 1)
        throw Error("denied");
      return run(cmd, args, opts);
    }),
    { message: "R2 rehearsal failed" },
  );
  assert.equal(attempts, 5);
  assert.equal(objects.size, 2);
});

test("failed write reports only fixed labels and never assumes cleanup", async () => {
  const { run } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        if (args[1] === "put-object")
          throw {
            stderr:
              "(AccessDenied) when calling the PutObject operation private diagnostic",
          };
        return run(cmd, args, opts);
      },
      (m) => messages.push(m),
    ),
  );
  assert.deepEqual(messages, ["Write denied. Cleanup unconfirmed."]);
});
test("report cleanup separately from an interrupted read", async () => {
  const { run, objects } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        if (objects.size && args[1] === "get-object")
          throw Error("private diagnostic");
        return run(cmd, args, opts);
      },
      (m) => messages.push(m),
    ),
  );
  assert.deepEqual(messages, ["Read failed. Created objects verified absent."]);
});
test("a failed deletion cannot produce a clean report", async () => {
  const { run } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        if (args[1] === "delete-object") throw Error("private diagnostic");
        return run(cmd, args, opts);
      },
      (m) => messages.push(m),
    ),
  );
  assert.deepEqual(messages, ["Cleanup failed. Cleanup unconfirmed."]);
});
test("an ambiguous marker write stays unconfirmed after acceptance cleanup", async () => {
  const { run, objects } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        const result = await run(cmd, args, opts);
        if (args[1] === "put-object" && objects.size === 2)
          throw Error("secret transport detail");
        return result;
      },
      (m) => messages.push(m),
    ),
  );
  assert.equal(objects.size, 1);
  assert.deepEqual(messages, ["Write failed. Cleanup unconfirmed."]);
});

test("withdraw during a decision read, then deny a second download", async () => {
  const { calls, run } = fixture();
  await rehearse(env, run);
  assert.equal(new Set(calls.map(([, key]) => key.split("/")[1])).size, 1);
  const activity = calls
    .filter(([, key]) => /\/(decisions|withdrawn)\//.test(key))
    .map(([op, key]) => op.split("-")[0] + " " + key.split("/")[3]);
  assert.deepEqual(activity, [
    "put decisions",
    "get withdrawn",
    "get decisions",
    "get withdrawn",
    "get withdrawn",
    "get decisions",
    "get withdrawn",
    "put withdrawn",
    "get withdrawn",
    "get withdrawn",
    "get withdrawn",
    "get withdrawn",
    "head decisions",
    "delete decisions",
    "get decisions",
    "head withdrawn",
    "delete withdrawn",
    "get withdrawn",
  ]);
});
test("a marker read outage is not evidence that withdrawal worked", async () => {
  const { run, objects } = fixture();
  let interrupted = false;
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      const k = args[args.indexOf("--key") + 1];
      if (
        args[1] === "get-object" &&
        k.includes("/withdrawn/") &&
        objects.has(k) &&
        !interrupted
      ) {
        interrupted = true;
        throw Error("unavailable");
      }
      return run(cmd, args, opts);
    }),
  );
  assert.ok(interrupted);
  assert.equal(objects.size, 0);
});
test("a replacement decision survives and retains its withdrawal marker", async () => {
  const { objects, run } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        const k = args[args.indexOf("--key") + 1];
        if (args[1] === "delete-object" && k.includes("/decisions/"))
          objects.set(k, "replacement");
        return run(cmd, args, opts);
      },
      (m) => messages.push(m),
    ),
  );
  assert.equal(objects.size, 2);
  assert.ok([...objects.keys()].some((k) => k.includes("/withdrawn/")));
  assert.deepEqual(messages, ["Cleanup failed. Cleanup unconfirmed."]);
});
test("an unconfirmed write without an ETag is never deleted", async () => {
  const { objects, run, calls } = fixture();
  await assert.rejects(
    rehearse(env, async (...args) => {
      const result = await run(...args);
      if (args[1][1] === "put-object") return { stdout: "{}" };
      return result;
    }),
  );
  assert.equal(objects.size, 1);
  assert.ok(!calls.some(([op]) => op === "delete-object"));
});

test("a changed tag stops cleanup before sending a delete request", async () => {
  const { objects, calls, run } = fixture();
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      const k = args[args.indexOf("--key") + 1];
      if (args[1] === "head-object" && k.includes("/decisions/"))
        objects.set(k, "replacement");
      return run(cmd, args, opts);
    }),
  );
  assert.equal(objects.size, 2);
  assert.ok(
    !calls.some(
      ([op, key]) => op === "delete-object" && key.includes("/decisions/"),
    ),
  );
});
test("an ambiguous absence response retains the decision block", async () => {
  const { objects, run } = fixture();
  let removed = false;
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      const k = args[args.indexOf("--key") + 1];
      if (k.includes("/decisions/")) {
        if (args[1] === "delete-object") removed = true;
        if (removed && args[1] === "get-object")
          throw { code: 1, stderr: "(NoSuchKey) when calling the GetObject" };
      }
      return run(cmd, args, opts);
    }),
  );
  assert.equal(objects.size, 1);
  assert.ok([...objects.keys()][0].includes("/withdrawn/"));
});

test("use structured GET errors with retries disabled", async () => {
  const { run, objects } = fixture();
  await rehearse(env, async (cmd, args, opts) => {
    if (args[1] === "get-object") {
      assert.equal(opts.env.AWS_CLI_ERROR_FORMAT, "json");
      assert.equal(opts.env.AWS_MAX_ATTEMPTS, "1");
    }
    return run(cmd, args, opts);
  });
  assert.equal(objects.size, 0);
});

test("unexpected CLI output cannot authorize a write on the first read", async () => {
  const { calls, run } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        try {
          return await run(cmd, args, opts);
        } catch (error) {
          throw { code: 254, stderr: "unexpected diagnostic\n" + error.stderr };
        }
      },
      (message) => messages.push(message),
    ),
  );
  assert.deepEqual(messages, ["Read failed. No write attempted."]);
  assert.deepEqual(
    calls.map(([op]) => op),
    ["get-object"],
  );
});

const absent = JSON.stringify(
  { Code: "NoSuchKey", Message: "private" },
  null,
  4,
);
for (const [index, [label, code, stderr]] of [
  [
    "Read denied.",
    254,
    JSON.stringify({ Code: "AccessDenied", Message: "private" }, null, 4),
  ],
  ["Read failed.", 1, absent],
  ["Read failed.", 254, absent + "\\nmore"],
  [
    "Read failed.",
    254,
    absent.replace('"Code":', '"Code": "AccessDenied",\\n    "Code":'),
  ],
  [
    "Read failed.",
    254,
    JSON.stringify({ Code: "AccessDenied", Message: "NoSuchKey" }, null, 4) +
      " trailing",
  ],
  [
    "Read failed.",
    254,
    "aws: [ERROR]: An error occurred (NoSuchKey) when calling the GetObject operation (reached max retries: 0): private",
  ],
].entries())
  test(
    "reject unexpected or denied AWS reads without disclosing details " + index,
    async () => {
      const messages = [],
        calls = [];
      await assert.rejects(
        rehearse(
          env,
          async (_, args) => {
            calls.push(args[1]);
            throw { code, stderr };
          },
          (m) => messages.push(m),
        ),
      );
      assert.deepEqual(calls, ["get-object"]);
      assert.deepEqual(messages, [label + " No write attempted."]);
    },
  );

test("the order rehearsal must reject a provider accepting a stale conditional write", async () => {
  const { run, objects } = fixture();
  let bypassed = false;
  await assert.rejects(
    rehearse(env, async (cmd, args, opts) => {
      const key = args[args.indexOf("--key") + 1];
      if (args[1] === "put-object" && args.includes("--if-match")) {
        const pos = args.indexOf("--if-match") + 1;
        if (args[pos] !== etag(objects.get(key))) {
          bypassed = true;
          args[pos] = etag(objects.get(key));
        }
      }
      return run(cmd, args, opts);
    }),
  );
  assert(bypassed);
  assert.equal(objects.size, 0);
});

test("unknown conditional write outcome cannot authorize cleanup of a changed object", async () => {
  const { run, objects } = fixture();
  const messages = [];
  await assert.rejects(
    rehearse(
      env,
      async (cmd, args, opts) => {
        const result = await run(cmd, args, opts);
        if (args[1] === "put-object" && args.includes("--if-match"))
          throw Error("lost reply");
        return result;
      },
      (m) => messages.push(m),
    ),
  );
  assert.equal(objects.size, 1);
  assert.match([...objects.keys()][0], /\/order\//);
  assert.deepEqual(messages, ["Order test failed. Cleanup unconfirmed."]);
});

const labHead = "45b96060e281d13561846e3537f5616c362c084d";
const labBase = "8cd09289ab905244ec440840bffce5b4b99c98e5";
const labEnv = {
  ...env,
  GITHUB_RUN_ID: "120",
  GITHUB_SHA: "c".repeat(40),
  CLA_LAB_HANDOFF: JSON.stringify({
    run: "120",
    main: "c".repeat(40),
    token: "example-token",
  }),
};

function githubLab(objects, fault) {
  let reads = 0;
  const writes = [];
  const repo = {
    id: 1496718664,
    full_name: "dadasco/kubecmdr-policy-rehearsal",
  };
  const url = "https://api.github.com/repos/" + repo.full_name + "/pulls/10";
  const merged = "e".repeat(40);
  const request = async (path, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer example-token");
    if (path === "https://api.github.com/installation/repositories")
      return Response.json({
        total_count: fault === "scope" ? 2 : 1,
        repositories: [repo],
      });
    if (path === url) {
      reads++;
      return Response.json({
        id: 5917185689,
        number: 10,
        state: writes.length ? "closed" : "open",
        merged: !!writes.length,
        merged_by: { id: fault === "actor" ? 1 : 370905790 },
        merge_commit_sha: merged,
        mergeable: true,
        draft: false,
        auto_merge: null,
        user: { id: 152498 },
        commits: 1,
        changed_files: 1,
        base: {
          repo,
          ref: "codex/cla-order-base-1219",
          sha: fault === "base" ? labHead : labBase,
        },
        head: {
          repo,
          ref: "codex/cla-order-head-1219",
          sha: fault === "late drift" && reads === 3 ? labBase : labHead,
        },
      });
    }
    assert.equal(path, url + "/merge");
    assert.equal(options.method, "PUT");
    writes.push(JSON.parse(options.body));
    const rows = [...objects]
      .filter(([key]) => key.includes("/order/"))
      .map(([, v]) => JSON.parse(v));
    assert.equal(rows[0].status, "suspended");
    assert.equal(rows[0].decision, null);
    assert.equal(rows[1].status, "consumed");
    if (fault === "timeout") throw Error("lost merge reply");
    return Response.json({ merged: true, sha: merged });
  };
  return { request, writes };
}
for (const fault of [
  "none",
  "actor",
  "late drift",
  "timeout",
  "scope",
  "base",
  "wrong run",
]) {
  test("R2 to lab merge and verified cleanup / " + fault, async () => {
    const { objects, run } = fixture();
    const { request, writes } = githubLab(objects, fault);
    const result = rehearse(
      fault === "wrong run" ? { ...labEnv, GITHUB_RUN_ID: "121" } : labEnv,
      run,
      undefined,
      request,
    );
    if (fault === "none") await result;
    else await assert.rejects(result, /R2 rehearsal failed/);
    assert.deepEqual(
      writes,
      ["none", "actor", "timeout"].includes(fault)
        ? [{ sha: labHead, merge_method: "merge" }]
        : [],
    );
    assert.equal(objects.size, 0);
  });
}

test("the temporary session must read and update only its own synthetic slot", async () => {
  for (const failure of ["none", "leak", "outage"]) {
    const { run, objects } = fixture();
    let negative = 0,
      positive = 0,
      writes = 0;
    const attempt = rehearse(env, async (cmd, args, options) => {
      const token = options.env.AWS_SESSION_TOKEN;
      if (token) {
        const key = args[args.indexOf("--key") + 1];
        const claims = JSON.parse(
          Buffer.from(
            Buffer.from(token, "base64").toString().split(".")[1],
            "base64url",
          ),
        );
        if (claims.paths.objectPaths[0] !== key) {
          negative++;
          if (failure === "leak") return { stdout: "{}" };
          if (failure === "outage") throw Error("offline");
        } else if (args[1] === "put-object") {
          assert.ok(args.includes("--if-match"));
          writes++;
        } else positive++;
      }
      return run(cmd, args, options);
    });
    if (failure === "none") {
      await attempt;
      assert.ok(positive >= 2 && writes >= 2);
    } else {
      await assert.rejects(attempt);
      assert.equal(writes, 0);
    }
    assert.equal(negative, 1);
    assert.equal(objects.size, 0);
  }
});

test("withdrawal requires exact marker bytes on initial verification and repeat, even if a reader would block", async () => {
  for (const badRead of [1, 3]) {
    const { run, objects } = fixture();
    let reads = 0,
      writes = 0,
      injected = false;
    await assert.rejects(
      rehearse(env, async (cmd, args, opts) => {
        const key = args[args.indexOf("--key") + 1];
        const marker = key.includes("/withdrawn/");
        if (marker && args[1] === "put-object") writes++;
        const result = await run(cmd, args, opts);
        if (
          marker &&
          args[1] === "get-object" &&
          objects.has(key) &&
          ++reads === badRead
        ) {
          injected = true;
          await writeFile(args.at(-1), '{"withdrawn":false}');
        }
        return result;
      }),
    );
    assert.equal(injected, true);
    assert.equal(writes, 1);
    assert.equal(objects.size, 0);
  }
});

import { exchange } from "./cla-relay-test.mjs";
test("separate lab peers sign two R2 challenges before withdrawal and reject stale consumption", async () => {
  const { run, objects, calls } = fixture();
  const env2 = { ...env, GITHUB_RUN_ID: "123", GITHUB_SHA: "a".repeat(40) };
  const expiry = String(Date.now() + 55000);
  const queues = [[expiry], []];
  const pending = [];
  function channel(index) {
    return {
      async read() {
        if (queues[index].length) return queues[index].shift();
        return new Promise((resolve) => {
          pending[index] = resolve;
        });
      },
      send(text) {
        const next = 1 - index;
        const payload = text.length === 43 ? expiry + "." + text : text;
        if (pending[next]) {
          pending[next](payload);
          pending[next] = null;
        } else queues[next].push(payload);
      },
    };
  }
  const reader = async (cmd, args, options) => {
    assert.equal(args[1], "get-object");
    assert(options.env.AWS_SESSION_TOKEN);
    return run(cmd, args, options);
  };
  await Promise.all([
    exchange(env2, "reader", channel(0), reader),
    exchange(env2, "merge", channel(1), run),
  ]);
  assert.equal(objects.size, 0);
  assert.equal(calls.filter(([op]) => op === "delete-object").length, 3);
  assert.equal(
    calls.filter(([op, key]) => op === "put-object" && key.includes("/order/"))
      .length,
    7,
  );
});

import {
  openLab,
  sealLab,
  openSession,
  sealSession,
} from "./cla-order-session.mjs";
const labIssuer = {
  ...env,
  GITHUB_RUN_ID: "123",
  GITHUB_SHA: "a".repeat(40),
  CLA_HANDOFF_KEY: "d".repeat(64),
};
const {
  R2_ACCESS_KEY_ID: issuerId,
  R2_SECRET_ACCESS_KEY: issuerSecret,
  ...labConsumer
} = labIssuer;
test("lab envelope rejects production, parent keys and changed binding", () => {
  const binding = "a".repeat(64);
  const consumer = {
    ...labConsumer,
    binding,
    CLA_SEALED_SESSION: sealLab({ ...labIssuer, binding }),
  };
  assert(openLab(consumer).sessionToken);
  assert.throws(() => openSession(consumer, binding));
  assert.throws(() =>
    openLab({
      ...consumer,
      CLA_SEALED_SESSION: sealSession(labIssuer, binding),
    }),
  );
  assert.throws(() =>
    openLab({
      ...consumer,
      R2_ACCESS_KEY_ID: issuerId,
      R2_SECRET_ACCESS_KEY: issuerSecret,
    }),
  );
  assert.throws(() => openLab({ ...consumer, binding: "b".repeat(64) }));
});
for (const mismatch of [false, true])
  test(
    "three lab jobs use one order and require matching cleanup receipt, mismatch=" +
      mismatch,
    async () => {
      const { run, objects, calls } = fixture();
      const expiry = String(Date.now() + 55000);
      const queues = { reader: [expiry], merge: [], intake: [] },
        pending = {};
      function deliver(role, value) {
        const resolve = pending[role];
        delete pending[role];
        if (resolve) resolve(value);
        else queues[role].push(value);
      }
      let greeting;
      function channel(role) {
        return {
          read: async () =>
            queues[role].length
              ? queues[role].shift()
              : new Promise((resolve) => {
                  pending[role] = resolve;
                }),
          send(text) {
            if (role === "reader" && text.length === 43) {
              greeting = expiry + "." + text;
              deliver("intake", greeting);
            } else if (role === "intake")
              deliver("merge", greeting + "." + text);
            else if (role === "merge" && text.includes(".")) {
              deliver(
                "intake",
                mismatch ? text.slice(0, 33) + "0".repeat(64) : text,
              );
              deliver("reader", "complete");
              deliver("merge", "complete");
            } else deliver(role === "reader" ? "merge" : "reader", text);
          },
        };
      }
      const limited = (cmd, args, options) => {
        assert(options.env.AWS_SESSION_TOKEN);
        assert(["get-object", "put-object"].includes(args[1]));
        if (args[1] === "put-object") assert(args.includes("--if-match"));
        return run(cmd, args, options);
      };
      const results = await Promise.allSettled(
        ["reader", "merge", "intake"].map((role) =>
          exchange(
            role === "merge"
              ? labConsumer
              : role === "reader"
                ? {
                    ...env,
                    GITHUB_RUN_ID: "123",
                    GITHUB_SHA: labIssuer.GITHUB_SHA,
                  }
                : labIssuer,
            role,
            channel(role),
            role === "intake" ? run : limited,
            undefined,
            true,
          ),
        ),
      );
      for (const result of results.slice(0, mismatch ? 2 : 3))
        if (result.status === "rejected") throw result.reason;
      assert.equal(results[2].status, mismatch ? "rejected" : "fulfilled");
      assert.equal(objects.size, mismatch ? 1 : 0);
      assert.equal(
        calls.filter(([op]) => op === "delete-object").length,
        mismatch ? 1 : 3,
      );
    },
  );
