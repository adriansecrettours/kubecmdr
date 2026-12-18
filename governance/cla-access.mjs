import { sign } from "node:crypto";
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
async function probe(key, ids, send, window) {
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
    if (window) {
      const name = "CLA_APPROVAL_WINDOW";
      const url =
        root +
        "/repos/dadasco/kubecmdr/environments/cla-reader/variables/" +
        name;
      for (let i = 0; i < 2; i++) {
        const result = await request(
          url,
          token,
          "GET",
          undefined,
          (path, options) =>
            send(path, {
              ...options,
              cache: "no-store",
              headers: { ...options.headers, "Cache-Control": "no-cache" },
            }),
        );
        check(result.name === name && result.value === "suspended");
      }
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
