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
