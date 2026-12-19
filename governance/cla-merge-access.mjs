import { sign } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { request, requireEvidence as check } from "./installation.mjs";

const root = "https://api.github.com";
const app = 6296080,
  installation = 194794312,
  org = 206176390,
  repo = 1493706001;
const permissions = {
  contents: "write",
  pull_requests: "read",
  metadata: "read",
};
const scoped = (p) =>
  isDeepStrictEqual(p.permissions, permissions) && p.events?.length === 0;
const selected = (list) =>
  list?.length === 1 &&
  list[0].id === repo &&
  list[0].full_name === "dadasco/kubecmdr" &&
  list[0].owner.id === org &&
  list[0].fork === false &&
  list[0].archived === false;

// The probe deliberately cannot mint a write token. No key, JWT or installation
// token leaves this function. Check the entire installation before downscoping.
export async function probeMergeKey(key, send = fetch) {
  const now = Math.floor(Date.now() / 1000);
  const encode = (obj) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  const payload =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iss: app, iat: now - 60, exp: now + 240 });
  const jwt =
    payload +
    "." +
    sign("RSA-SHA256", Buffer.from(payload), key).toString("base64url");
  const registration = await request(
    root + "/app",
    jwt,
    "GET",
    undefined,
    send,
  );
  check(
    registration.id === app &&
      registration.slug === "kubecmdr-cla-merge" &&
      registration.owner.id === org &&
      scoped(registration),
  );
  const installs = await request(
    root + "/app/installations",
    jwt,
    "GET",
    undefined,
    send,
  );
  const [entry] = installs;
  check(
    installs.length === 1 &&
      entry.id === installation &&
      entry.app_id === app &&
      entry.target_type === "Organization" &&
      entry.account.id === org &&
      entry.repository_selection === "selected" &&
      entry.suspended_at === null &&
      scoped(entry),
  );
  const read = { ...permissions, contents: "read" };
  const grant = await request(
    root + "/app/installations/" + installation + "/access_tokens",
    jwt,
    "POST",
    { permissions: read },
    send,
  );
  const token = grant.token;
  check(typeof token === "string" && token.length > 0);
  try {
    check(isDeepStrictEqual(grant.permissions, read));
    const list = await request(
      root + "/installation/repositories",
      token,
      "GET",
      undefined,
      send,
    );
    check(list.total_count === 1 && selected(list.repositories));
  } finally {
    const response = await send(root + "/installation/token", {
      method: "DELETE",
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "kubecmdr-cla-merge",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    check(response.status === 204);
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await probeMergeKey(process.env.CLA_MERGE_APP_KEY);
    console.log("Verified merge App scope and revoked read-only token.");
  } catch {
    console.error(
      "Merge App verification incomplete. Check scope and token revocation.",
    );
    process.exitCode = 1;
  }
}
