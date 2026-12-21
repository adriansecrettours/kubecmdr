import { verifyCustodianPin } from "./cla-approvals.mjs";
import { createHash, sign } from "node:crypto";
import { request, requireEvidence as check } from "./installation.mjs";

const root = "https://api.github.com";
const owner = 206176390;

function readOnly(p, permission) {
  return (
    p[permission] === "read" &&
    p.metadata === "read" &&
    Object.keys(p).length === 2
  );
}

export function probeAccess(env, send = fetch) {
  return probe(env.CLA_APPROVAL_APP_KEY, env.CLA_APPROVAL_IDS, send, false);
}
export function probeWindow(env, send = fetch) {
  return probe(env.CLA_WINDOW_APP_KEY, env.CLA_WINDOW_IDS, send, true);
}
// Exact commissioning pins. Rotation or recovery requires independent review.
export const treePin =
  "684507d36d85bbee87ec60926ca317cff2f30b983128341d956010474e1525dd";
const suspendedPin =
  "6577f09b9e9efd6161ebb45898fdc127ba89f80b09433d343d2be4e9660eca40";

export async function probeRecovery(env, mode, send = fetch) {
  check(mode === "custodian" || mode === "window");
  if (mode === "custodian")
    return probe(
      env.CLA_APPROVAL_APP_KEY,
      env.CLA_APPROVAL_IDS,
      send,
      false,
      treePin,
    );
  return probe(
    env.CLA_WINDOW_APP_KEY,
    env.CLA_WINDOW_IDS,
    send,
    true,
    suspendedPin,
  );
}
async function probe(key, ids, send, window, anchor, use) {
  const slug = window ? "kubecmdr-cla-window" : "kubecmdr-cla-reader";
  const permission = window ? "environments" : "contents";
  check(/^\d+:\d+:\d+$/.test(ids));
  const [app, installation, repo] = ids.split(":").map(Number);
  check(
    [app, installation, repo].every((n) => Number.isSafeInteger(n) && n > 0),
  );
  if (window) check(repo === 1493706001);
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const data =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 240, iss: app });
  const jwt =
    data +
    "." +
    sign("RSA-SHA256", Buffer.from(data), key).toString("base64url");
  const get = (path) => request(root + path, jwt, "GET", undefined, send);
  const registration = await get("/app");
  check(
    registration.id === app &&
      registration.slug === slug &&
      registration.owner.id === owner &&
      readOnly(registration.permissions, permission) &&
      registration.events.length === 0,
  );
  const path = "/app/installations";
  const list = await get(path);
  const [entry] = list;
  check(
    list.length === 1 &&
      entry.id === installation &&
      entry.app_id === app &&
      entry.account.id === owner &&
      entry.target_type === "Organization" &&
      entry.repository_selection === "selected" &&
      entry.suspended_at === null &&
      readOnly(entry.permissions, permission) &&
      entry.events.length === 0,
  );
  const grant = await request(
    root + path + "/" + installation + "/access_tokens",
    jwt,
    "POST",
    {
      repository_ids: [repo],
      permissions: { [permission]: "read", metadata: "read" },
    },
    send,
  );
  const token = grant.token;
  check(typeof token === "string" && token.length > 0);
  try {
    check(readOnly(grant.permissions, permission));
    const result = await request(
      root + "/installation/repositories",
      token,
      "GET",
      undefined,
      send,
    );
    const [target] = result.repositories;
    check(
      result.total_count === 1 &&
        result.repositories.length === 1 &&
        target.id === repo &&
        target.owner.id === owner &&
        target.private === !window &&
        target.fork === false &&
        target.archived === false,
    );
    const fresh = (path, options) =>
      send(path, {
        ...options,
        cache: "no-store",
        headers: { ...options.headers, "Cache-Control": "no-cache" },
      });
    if (window) {
      const variable = async (name) => {
        const url =
          root +
          "/repos/dadasco/kubecmdr/environments/cla-reader/variables/" +
          name;
        const result = await request(url, token, "GET", undefined, fresh);
        check(result.name === name);
        return result;
      };
      if (use) return await use(variable);
      for (let i = 0; i < 2; i++) {
        const w = await variable("CLA_APPROVAL_WINDOW");
        check(w.value === "suspended");
        if (anchor) {
          const c = await variable("CLA_RECOVERY_CUTOFF");
          verifyRecoveryCutoff(w, c, anchor, Date.now());
        }
      }
    } else if (anchor) {
      const call = (path, method, body) => {
        check(path === "/graphql" && method === "POST");
        return request(root + path, token, method, body, fresh);
      };
      if (use) return await use(call, repo);
      for (let i = 0; i < 2; i++) await verifyCustodianPin(call, repo, anchor);
    }
  } finally {
    const revoked = await send(root + "/installation/token", {
      method: "DELETE",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "kubecmdr-cla",
      },
      signal: AbortSignal.timeout(15000),
    });
    check(revoked.status === 204);
  }
}

if (import.meta.main) {
  try {
    await probeAccess(process.env);
    console.log("CLA reader token scope verified and token revoked.");
  } catch {
    console.error("CLA reader access could not be verified.");
    process.exitCode = 1;
  }
}

export function verifyRecoveryCutoff(w, c, anchor, now) {
  check(
    w.name === "CLA_APPROVAL_WINDOW" &&
      w.value === "suspended" &&
      c.name === "CLA_RECOVERY_CUTOFF",
  );
  const cutoff = Date.parse(c.value);
  check(
    Number.isSafeInteger(cutoff) &&
      cutoff > 0 &&
      cutoff < now &&
      new Date(cutoff).toISOString() === c.value,
  );
  const bytes = JSON.stringify([
    "kubecmdr/cla-recovery/v1",
    w.updated_at,
    c.value,
    c.updated_at,
  ]);
  check(createHash("sha256").update(bytes).digest("hex") === anchor);
}

// No workflow entry point. Keep both read-only installations scoped to this
// evaluation. Neither token is returned or placed in the storage environment.
export async function verifyPrivateApproval(env, input, send = fetch) {
  try {
    const { evaluateApproval } = await import("./cla-authority.mjs");
    return await probe(
      env.CLA_WINDOW_APP_KEY,
      env.CLA_WINDOW_IDS,
      send,
      true,
      undefined,
      async (variable) => {
        check((await variable("CLA_APPROVAL_WINDOW")).value !== "suspended");
        return await probe(
          env.CLA_APPROVAL_APP_KEY,
          env.CLA_APPROVAL_IDS,
          send,
          false,
          treePin,
          (call, repositoryId) =>
            evaluateApproval(env, input, {
              call,
              repositoryId,
              variable,
              treePin,
              cutoffPin:
                "ad36b95ef3a72f336f49d381a788106d69347257a1d44460ed52a5e2ea4fe5bb",
            }),
        );
      },
    );
  } catch {
    throw Error("Private approval verification unavailable");
  }
}
