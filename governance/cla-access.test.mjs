import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import {
  probeRecovery,
  verifyRecoveryCutoff,
  probeAccess,
  probeWindow,
} from "./cla-access.mjs";
const env = {
  CLA_APPROVAL_IDS: "11:22:33",
  CLA_APPROVAL_APP_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey,
};
const owner = { id: 206176390 };
function mock(window = false) {
  const permission = window ? "environments" : "contents";
  const repoId = window ? 1493706001 : 33;
  const common = {
    permissions: { metadata: "read", [permission]: "read" },
    events: [],
  };
  const app = {
    ...common,
    id: 11,
    slug: window ? "kubecmdr-cla-window" : "kubecmdr-cla-reader",
    owner,
  };
  const installation = {
    ...common,
    id: 22,
    app_id: 11,
    account: owner,
    target_type: "Organization",
    repository_selection: "selected",
    suspended_at: null,
  };
  const grant = { permissions: { ...common.permissions }, token: "synthetic" };
  const repo = {
    id: repoId,
    owner,
    private: !window,
    archived: false,
    fork: false,
  };
  const result = { total_count: 1, repositories: [repo] };
  const routes = [
    ["GET", "/app", app],
    ["GET", "/app/installations", [installation]],
    ["POST", "/app/installations/22/access_tokens", grant],
    ["GET", "/installation/repositories", result],
    ["DELETE", "/installation/token", null],
  ];
  const variable = { name: "CLA_APPROVAL_WINDOW", value: "suspended" };
  if (window)
    routes.push([
      "GET",
      "/repos/dadasco/kubecmdr/environments/cla-reader/variables/CLA_APPROVAL_WINDOW",
      variable,
    ]);
  const calls = [];
  async function send(url, options) {
    const route = routes.find(
      ([method, path]) =>
        options.method === method && url === "https://api.github.com" + path,
    );
    assert.ok(route);
    assert.equal(options.redirect, "error");
    calls.push(options.method);
    if (options.method === "POST")
      assert.deepEqual(JSON.parse(options.body), {
        repository_ids: [repoId],
        permissions: { metadata: "read", [permission]: "read" },
      });
    if (routes.indexOf(route) >= 3)
      assert.equal(options.headers.Authorization, "Bearer synthetic");
    return route[2] === null
      ? new Response(null, { status: 204 })
      : Response.json(route[2]);
  }
  return { variable, app, installation, grant, repo, result, send, calls };
}
test("mint and revoke a single-repository read token without reading records", async () => {
  const m = mock();
  await probeAccess(env, m.send);
  assert.deepEqual(m.calls, ["GET", "GET", "POST", "GET", "DELETE"]);
});
test("reject installation drift before requesting credentials", async () => {
  for (const change of [
    (m) => (m.app.permissions.checks = "write"),
    (m) => m.app.events.push("push"),
    (m) => (m.installation.repository_selection = "all"),
    (m) => (m.installation.suspended_at = "today"),
    (m) => m.installation.id++,
  ]) {
    const m = mock();
    change(m);
    await assert.rejects(probeAccess(env, m.send));
    assert.ok(!m.calls.includes("POST"));
  }
});
test("reject scope drift and revoke even on failed verification", async () => {
  for (const change of [
    (m) => (m.grant.permissions.contents = "write"),
    (m) => (m.repo.private = false),
    (m) => m.result.total_count++,
    (m) => m.repo.id++,
  ]) {
    const m = mock();
    change(m);
    await assert.rejects(probeAccess(env, m.send));
    assert.equal(m.calls.at(-1), "DELETE");
  }
});
test("a failed revocation fails the probe", async () => {
  const m = mock();
  await assert.rejects(
    probeAccess(env, (url, o) =>
      o.method === "DELETE"
        ? new Response(null, { status: 403 })
        : m.send(url, o),
    ),
  );
});
const windowEnv = {
  CLA_WINDOW_IDS: "11:22:1493706001",
  CLA_WINDOW_APP_KEY: env.CLA_APPROVAL_APP_KEY,
};
test("read only the suspended window twice and revoke the environment token", async () => {
  const m = mock(true);
  await probeWindow(windowEnv, m.send);
  assert.deepEqual(m.calls, [
    "GET",
    "GET",
    "POST",
    "GET",
    "GET",
    "GET",
    "DELETE",
  ]);
});
test("reject a changed window during verification and revoke", async () => {
  const m = mock(true);
  await assert.rejects(
    probeWindow(windowEnv, async (...args) => {
      if (m.calls.length === 5) m.variable.value = "active";
      return m.send(...args);
    }),
  );
  assert.equal(m.calls.at(-1), "DELETE");
});
test("never substitute the private contents reader or allow environment writes", async () => {
  for (const change of [
    (m) => (m.app.slug = "kubecmdr-cla-reader"),
    (m) => (m.installation.permissions.environments = "write"),
    (m) => (m.app.permissions.contents = "read"),
  ]) {
    const m = mock(true);
    change(m);
    await assert.rejects(probeWindow(windowEnv, m.send));
    assert.ok(!m.calls.includes("POST"));
  }
});

test("bind the cutoff and both update times to an independently pinned suspension", () => {
  const w = {
    name: "CLA_APPROVAL_WINDOW",
    value: "suspended",
    updated_at: "2026-01-01T00:00:00Z",
  };
  const c = {
    name: "CLA_RECOVERY_CUTOFF",
    value: "2026-01-02T00:00:00.000Z",
    updated_at: "2026-01-02T00:00:01Z",
  };
  const now = Date.parse(c.updated_at);
  const anchor = createHash("sha256")
    .update(
      JSON.stringify([
        "kubecmdr/cla-recovery/v1",
        w.updated_at,
        c.value,
        c.updated_at,
      ]),
    )
    .digest("hex");
  verifyRecoveryCutoff(w, c, anchor, now);
  for (const args of [
    [w, { ...c, value: "2026-01-01T00:00:00.000Z" }],
    [w, { ...c, updated_at: w.updated_at }],
    [{ ...w, updated_at: c.updated_at }, c],
    [{ ...w, value: "active" }, c],
    [w, { ...c, value: "invalid" }],
  ])
    assert.throws(() => verifyRecoveryCutoff(...args, anchor, now));
  assert.throws(() => verifyRecoveryCutoff(w, c, anchor, Date.parse(c.value)));
});

for (const mode of ["window", "custodian"]) {
  test(
    "reject unpinned " + mode + " data and revoke the scoped token",
    async () => {
      const window = mode === "window",
        m = mock(window);
      let queried = false;
      await assert.rejects(
        probeRecovery(window ? windowEnv : env, mode, async (url, o) => {
          if (
            url.endsWith(window ? "/variables/CLA_RECOVERY_CUTOFF" : "/graphql")
          ) {
            queried = true;
            assert.equal(o.cache, "no-store");
            assert.equal(o.headers.Authorization, "Bearer synthetic");
            if (!window)
              assert.deepEqual(JSON.parse(o.body).variables, {
                path: "custodian.pub",
              });
            return Response.json(
              window
                ? {
                    name: "CLA_RECOVERY_CUTOFF",
                    value: "2026-01-01T00:00:00.000Z",
                  }
                : { errors: [{}] },
            );
          }
          return m.send(url, o);
        }),
      );
      assert(queried);
      assert.equal(m.calls.at(-1), "DELETE");
    },
  );
}
test("do not mint a token for an unknown recovery mode", async () => {
  const m = mock();
  await assert.rejects(probeRecovery(env, "other", m.send));
  assert.deepEqual(m.calls, []);
});

test("suspension stops private evaluation before acquiring record access", async () => {
  const { verifyPrivateApproval } = await import("./cla-access.mjs");
  const m = mock(true);
  await assert.rejects(
    verifyPrivateApproval(
      {
        ...env,
        CLA_WINDOW_APP_KEY: env.CLA_APPROVAL_APP_KEY,
        CLA_WINDOW_IDS: "11:22:1493706001",
      },
      {},
      m.send,
    ),
    /Private approval verification unavailable/,
  );
  assert.deepEqual(m.calls, ["GET", "GET", "POST", "GET", "GET", "DELETE"]);
});
