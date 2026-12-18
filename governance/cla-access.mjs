import { sign } from "node:crypto";
import { request, requireEvidence as check } from "./installation.mjs";

const root = "https://api.github.com";
const owner = 206176390;
const slug = "kubecmdr-cla-reader";
function readOnly(p) {
  return (
    p.contents === "read" &&
    p.metadata === "read" &&
    Object.keys(p).length === 2
  );
}

export async function probeAccess(env, send = fetch) {
  const { CLA_APPROVAL_APP_KEY: key, CLA_APPROVAL_IDS: ids } = env;
  check(/^\d+:\d+:\d+$/.test(ids));
  const [app, installation, repo] = ids.split(":").map(Number);
  check(
    [app, installation, repo].every((n) => Number.isSafeInteger(n) && n > 0),
  );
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
      readOnly(registration.permissions) &&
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
      readOnly(entry.permissions) &&
      entry.events.length === 0,
  );
  const grant = await request(
    root + path + "/" + installation + "/access_tokens",
    jwt,
    "POST",
    {
      repository_ids: [repo],
      permissions: { contents: "read", metadata: "read" },
    },
    send,
  );
  const token = grant.token;
  check(typeof token === "string" && token.length > 0);
  try {
    check(readOnly(grant.permissions));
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
        target.private === true &&
        target.fork === false &&
        target.archived === false,
    );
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
