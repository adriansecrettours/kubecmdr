import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { rehearse } from "./cla-rehearsal.mjs";

const env = {
  GITHUB_REPOSITORY_ID: "1493706001",
  GITHUB_REF: "refs/heads/main",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_ACTOR_ID: "152498",
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_ACCESS_KEY_ID: "example",
  R2_SECRET_ACCESS_KEY: "example-secret",
};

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
      /^rehearsal\/[0-9a-f]{32}\/v1\/(acceptance|blocked)\/[a-f0-9]{64}$/,
    );
    assert.equal(args.includes(env.R2_SECRET_ACCESS_KEY), false);
    assert.equal(options.env.AWS_SECRET_ACCESS_KEY, env.R2_SECRET_ACCESS_KEY);
    assert.equal(args[args.indexOf("--bucket") + 1], "kubecmdr-cla");
    assert.equal(
      args[args.indexOf("--endpoint-url") + 1],
      "https://" + env.R2_ACCOUNT_ID + ".eu.r2.cloudflarestorage.com",
    );
    if (op === "put-object") {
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
    } else if (op === "get-object") {
      if (!objects.has(key))
        throw {
          stderr:
            "An error occurred (NoSuchKey) when calling the GetObject operation",
        };
      await writeFile(args.at(-1), objects.get(key));
    } else {
      assert.equal(op, "delete-object");
      assert.equal(objects.delete(key), true);
    }
  }
  return { objects, calls, run };
}
test("R2 rehearsal removes only its two created objects and checks absence", async () => {
  const { objects, calls, run } = fixture();
  await rehearse(env, run);
  assert.equal(objects.size, 0);
  assert.equal(calls.filter(([op]) => op === "delete-object").length, 2);
  assert.equal(calls.at(-1)[0], "get-object");
});
test("reject non-main, automatic, repeated and unauthorized runs before access", async () => {
  const { calls, run } = fixture();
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
test("report failed cleanup and still remove the other synthetic object", async () => {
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
  assert.equal(attempts, 2);
  assert.equal(objects.size, 1);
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
