import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { probeMergeKey } from "./cla-merge-access.mjs";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
test("merge probe verifies the entire installation and revokes even on scope drift", async () => {
  for (const mode of [
    "ok",
    "registration",
    "install",
    "extra",
    "scope",
    "grant",
    "revoke",
  ]) {
    const permissions = {
      contents: "write",
      pull_requests: "read",
      metadata: "read",
    };
    const owner = { id: 206176390 };
    const seen = [];
    const pending = probeMergeKey(privateKey, async (url, o) => {
      const path = new URL(url).pathname;
      assert.equal(o.redirect, "error");
      seen.push(path);
      const response = (data) => Response.json(data);
      switch (path) {
        case "/app":
          return response({
            id: 6296080,
            owner,
            slug: "kubecmdr-cla-merge",
            permissions,
            events: mode === "registration" ? ["push"] : [],
          });
        case "/app/installations":
          return response([
            {
              id: 194794312,
              app_id: 6296080,
              target_type: "Organization",
              account: owner,
              repository_selection: mode === "install" ? "all" : "selected",
              suspended_at: null,
              permissions,
              events: [],
            },
          ]);
        case "/app/installations/194794312/access_tokens": {
          const read = { ...permissions, contents: "read" };
          assert.deepEqual(JSON.parse(o.body), { permissions: read });
          return response({
            permissions: mode === "grant" ? permissions : read,
            token: "test",
          });
        }
        case "/installation/repositories":
          return response({
            total_count: mode === "extra" ? 2 : 1,
            repositories: [
              {
                id: mode === "scope" ? 1 : 1493706001,
                full_name: "dadasco/kubecmdr",
                owner,
                fork: false,
                archived: false,
              },
            ],
          });
        case "/installation/token":
          assert.equal(o.method, "DELETE");
          return new Response(null, { status: mode === "revoke" ? 403 : 204 });
        default:
          assert.fail();
      }
    });
    if (mode === "ok") await pending;
    else await assert.rejects(pending);
    if (["registration", "install"].includes(mode)) assert.ok(seen.length <= 2);
    else assert.equal(seen.at(-1), "/installation/token");
  }
});

test("order credentials allow a single EU object for five minutes without parent fallback", async () => {
  const { createHash, createHmac } = await import("node:crypto");
  const { issueOrderSession, orderCredentials } =
    await import("./cla-order-session.mjs");
  const parent = {
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64),
  };
  const s = issueOrderSession(parent);
  const env = { R2_ACCOUNT_ID: parent.R2_ACCOUNT_ID, CLA_ORDER_SESSION: s };
  const creds = orderCredentials(env);
  const raw = Buffer.from(creds.sessionToken, "base64").toString();
  assert.ok(raw.startsWith("jwt/"));
  const jwt = raw.slice(4);
  const [header, data, mac] = jwt.split(".");
  assert.equal(creds.accessKeyId, parent.R2_ACCESS_KEY_ID);
  assert.equal(
    creds.secretAccessKey,
    createHash("sha256").update(jwt).digest("hex"),
  );
  assert.equal(
    mac,
    createHmac("sha256", parent.R2_SECRET_ACCESS_KEY)
      .update(header + "." + data)
      .digest("base64url"),
  );
  assert.deepEqual(JSON.parse(Buffer.from(data, "base64url")), {
    bucket: "kubecmdr-cla",
    actions: ["GetObject", "PutObject"],
    paths: { prefixPaths: [], objectPaths: ["v1/order/current"] },
    sub: parent.R2_ACCOUNT_ID,
    iss: parent.R2_ACCESS_KEY_ID,
    aud: parent.R2_ACCOUNT_ID + ".eu.r2.cloudflarestorage.com",
    iat: s.iat,
    exp: s.iat + 300,
  });
  for (const change of [
    { iat: s.iat - 300 },
    { iat: s.iat + 60 },
    { mac: "" },
    { account: "d".repeat(32) },
    { scope: "admin-read-write" },
  ])
    assert.throws(() =>
      orderCredentials({ ...env, CLA_ORDER_SESSION: { ...s, ...change } }),
    );
  assert.throws(() => orderCredentials({ ...env, ...parent }));
  assert.throws(() => orderCredentials(parent));
});

test("encrypted session cannot cross runs, retries, keys or decisions", async () => {
  const { sealSession, openSession } = await import("./cla-order-session.mjs");
  const common = {
    CLA_HANDOFF_KEY: "d".repeat(64),
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "1",
    R2_ACCOUNT_ID: "a".repeat(32),
  };
  const writer = {
    ...common,
    R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64),
  };
  const decision = "e".repeat(64);
  const text = sealSession(writer, decision);
  assert.notEqual(text, sealSession(writer, decision));
  const env = { ...common, CLA_SEALED_SESSION: text };
  assert.deepEqual(Object.keys(openSession(env, decision)), [
    "R2_ACCOUNT_ID",
    "CLA_ORDER_SESSION",
  ]);
  assert.throws(() => openSession(env, "f".repeat(64)));
  for (const patch of [
    { GITHUB_RUN_ID: "124" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { CLA_HANDOFF_KEY: "b".repeat(64) },
    { CLA_SEALED_SESSION: text.slice(1) },
    writer,
  ])
    assert.throws(() => openSession({ ...env, ...patch }, decision));
});

test("pilot verifies read scope first, permits one PUT and revokes both grants on lost responses", async () => {
  const { runPilot } = await import("./cla-merge-access.mjs");
  const owner = { id: 206176390 };
  const permissions = {
    contents: "write",
    pull_requests: "read",
    metadata: "read",
  };
  const repositories = [
    {
      id: 1493706001,
      full_name: "dadasco/kubecmdr",
      owner,
      fork: false,
      archived: false,
    },
  ];
  const body = { sha: "f".repeat(40), merge_method: "merge" };
  for (const fault of ["none", "lost", "revocation", "duplicate", "extra"]) {
    const revoked = [];
    let writes = 0;
    const pending = runPilot(
      privateKey,
      async (put) => {
        const send = () => put("pulls/3/merge", body);
        const result = await send();
        if (fault === "duplicate") await send();
        return result;
      },
      async (url, options) => {
        const path = new URL(url).pathname;
        if (path === "/app")
          return Response.json({
            owner,
            id: 6296080,
            slug: "kubecmdr-cla-merge",
            permissions,
            events: [],
          });
        if (path === "/app/installations")
          return Response.json([
            {
              id: 194794312,
              app_id: 6296080,
              target_type: "Organization",
              account: owner,
              repository_selection: "selected",
              suspended_at: null,
              permissions,
              events: [],
            },
          ]);
        if (path.endsWith("/access_tokens")) {
          const requested = JSON.parse(options.body);
          if (requested.permissions.contents === "read")
            return Response.json({
              token: "read",
              permissions: requested.permissions,
            });
          assert.deepEqual(revoked, ["Bearer read"]);
          assert.deepEqual(requested, {
            repository_ids: [1493706001],
            permissions,
          });
          return Response.json({
            token: "write",
            permissions,
            repositories:
              fault === "extra"
                ? repositories.concat(repositories)
                : repositories,
          });
        }
        if (path === "/installation/repositories")
          return Response.json({ total_count: 1, repositories });
        if (path === "/installation/token") {
          assert.equal(options.method, "DELETE");
          revoked.push(options.headers.Authorization);
          return new Response(null, {
            status: fault === "revocation" && revoked.length === 2 ? 403 : 204,
          });
        }
        assert.equal(path, "/repos/dadasco/kubecmdr/pulls/3/merge");
        assert.equal(options.method, "PUT");
        assert.equal(options.headers.Authorization, "Bearer write");
        assert.deepEqual(JSON.parse(options.body), body);
        writes++;
        if (fault === "lost") throw Error();
        return Response.json({ merged: true });
      },
    );
    if (fault === "none") assert.deepEqual(await pending, { merged: true });
    else await assert.rejects(pending);
    assert.deepEqual(revoked, ["Bearer read", "Bearer write"]);
    assert.equal(writes, fault === "extra" ? 0 : 1);
  }
});
