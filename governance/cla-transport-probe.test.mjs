import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { diagnostic } from "./cla-transport-probe.mjs";
import { preflight } from "./cla-source-preflight.mjs";
import { invitation } from "./cla-activation.mjs";
import { revision } from "./github.mjs";

test("the pinned reader signs only two independently derived diagnostic rounds", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pin = publicKey.export({ format: "jwk" }).x;
  const env = { GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "42" };
  const reader = {
    ...env,
    CLA_RELAY_DIAGNOSTIC_KEY: privateKey
      .export({ format: "der", type: "pkcs8" })
      .toString("base64"),
  };
  const expiry = String(Date.now() + 45000);
  const pair = () => {
    const q = [];
    return { send: (value) => q.push(value), read: async () => q.shift() };
  };
  const questions = pair(),
    answers = pair();
  const start = () =>
    diagnostic(
      env,
      "merge",
      { send: questions.send, read: answers.read },
      expiry,
      pin,
    );
  function pipe() {
    const next = () => {
      const { promise, resolve } = Promise.withResolvers();
      return { promise, resolve };
    };
    let slot = next();
    return {
      read: async () => {
        const result = await slot.promise;
        slot = next();
        return result;
      },
      send: (value) => slot.resolve(value),
    };
  }
  const a = pipe(),
    b = pipe();
  await Promise.all([
    diagnostic(
      reader,
      "reader",
      {
        read: a.read,
        send: (v) => {
          answers.send(v);
          b.send(v);
        },
      },
      expiry,
      pin,
    ),
    diagnostic(
      env,
      "merge",
      {
        send: (v) => {
          questions.send(v);
          a.send(v);
        },
        read: b.read,
      },
      expiry,
      pin,
    ),
  ]);
  const first = await questions.read(),
    second = await questions.read();
  assert.notEqual(first, second);
  await assert.rejects(
    diagnostic(
      reader,
      "reader",
      { read: async () => second, send: assert.fail },
      expiry,
      pin,
    ),
  );
  await assert.rejects(
    diagnostic(
      reader,
      "reader",
      { read: async () => first, send: assert.fail },
      expiry,
    ),
  );
  await assert.rejects(
    diagnostic(reader, "reader", {}, String(Date.now() - 1), pin),
  );
  const stale = await answers.read();
  answers.send(stale);
  await assert.rejects(start());
  await assert.rejects(
    diagnostic(
      { ...env, GITHUB_RUN_ID: "43" },
      "merge",
      { send: () => {}, read: async () => stale },
      expiry,
      pin,
    ),
  );
});

test("source preflight requires two matching complete snapshots and the precise invitation", async () => {
  const now = Date.UTC(2027, 0, 1);
  const pr = {
    repoId: 1493706001,
    sourceRepoId: 42,
    prNumber: 51,
    headSha: "b".repeat(40),
    baseSha: "a".repeat(40),
    base: "main",
    ready: true,
    createdAt: now - 5000,
  };
  const user = { databaseId: 918 };
  const list = (item) => ({
    totalCount: 1,
    pageInfo: { hasNextPage: false },
    nodes: [item],
  });
  const pull = {
    number: 51,
    state: "OPEN",
    baseRefName: "main",
    baseRefOid: pr.baseSha,
    headRefOid: pr.headSha,
    createdAt: new Date(pr.createdAt).toISOString(),
    isDraft: false,
    headRepository: { databaseId: 42 },
    author: { __typename: "User", ...user },
    commits: list({
      commit: {
        oid: pr.headSha,
        message: "fixture",
        author: { user },
        authors: list({ user }),
        signature: { isValid: true, state: "VALID", signer: user },
      },
    }),
  };
  let enabled = "true",
    reads = 0,
    drift = false;
  const row = {
    app: { id: 6214250 },
    name: "kubecmdr-policy",
    head_sha: pr.headSha,
    status: "completed",
    conclusion: "failure",
    completed_at: new Date(now - 1000).toISOString(),
    external_id: JSON.stringify(revision(pr)),
    output: invitation(pr, true),
  };
  function call(path) {
    if (path.endsWith("CLA_COLLECTION_ENABLED")) return { value: enabled };
    if (path === "/graphql")
      return {
        data: { repository: { databaseId: pr.repoId, pullRequest: pull } },
      };
    if (path.endsWith("/commits/main"))
      return { sha: drift && ++reads === 2 ? pr.headSha : pr.baseSha };
    assert.match(path, /check-runs/);
    return { total_count: 1, check_runs: [row] };
  }
  const run = () => preflight(call, 51, () => now);
  assert.equal(await run(), 1);
  drift = true;
  await assert.rejects(run());
  drift = false;
  enabled = "false";
  await assert.rejects(run());
  enabled = "true";
  pull.isDraft = true;
  await assert.rejects(run());
  pull.isDraft = false;
  user.databaseId = pull.author.databaseId = 279047136;
  assert.equal(await run(), 1);
  user.databaseId = pull.author.databaseId = 152498;
  await assert.rejects(run());
  user.databaseId = pull.author.databaseId = 918;
  row.output.title = "unverified";
  await assert.rejects(run());
});
