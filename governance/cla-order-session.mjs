import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createHash,
  createHmac,
} from "node:crypto";

function check(ok) {
  if (!ok) throw Error("Order session unavailable");
}
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);
function payload(account, issuer, iat, rehearsalPath) {
  check(
    typeof account === "string" &&
      /^[a-f0-9]{32}$/.test(account) &&
      typeof issuer === "string" &&
      /^[a-f0-9]{32}$/.test(issuer) &&
      Number.isSafeInteger(iat),
  );
  return (
    encode({ alg: "HS256", typ: "JWT" }) +
    "." +
    encode({
      bucket: rehearsalPath ? "kubecmdr-cla-rehearsal" : "kubecmdr-cla",
      actions: ["GetObject", "PutObject"],
      paths: {
        prefixPaths: [],
        objectPaths: [rehearsalPath ?? "v1/order/current"],
      },
      sub: account,
      iss: issuer,
      aud: account + ".eu.r2.cloudflarestorage.com",
      iat,
      exp: iat + 300,
    })
  );
}

// Call only inside the protected writer. The returned envelope is a bearer
// credential. Never use job outputs, artifacts or logs to transport it.
export function issueOrderSession({
  R2_ACCOUNT_ID: account,
  R2_ACCESS_KEY_ID: issuer,
  R2_SECRET_ACCESS_KEY: secret,
}) {
  return issue(account, issuer, secret);
}
function issue(account, issuer, secret, rehearsalPath) {
  check(typeof secret === "string" && /^[a-f0-9]{64}$/.test(secret));
  const iat = seconds();
  const body = payload(account, issuer, iat, rehearsalPath);
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return { account, issuer, iat, mac };
}

// The trusted channel authenticates the issuer and pins the expected account.
// R2 authenticates the signature. Reconstruct the exact claims locally so no
// general-purpose token, endpoint or long-lived secret can be supplied.
export function orderCredentials(env) {
  return validate(env);
}
function validate(
  {
    R2_ACCOUNT_ID,
    CLA_ORDER_SESSION: s,
    R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY,
  },
  path,
) {
  check(
    !R2_ACCESS_KEY_ID &&
      !R2_SECRET_ACCESS_KEY &&
      s &&
      Object.keys(s).sort().join() === "account,iat,issuer,mac" &&
      s.account === R2_ACCOUNT_ID &&
      typeof s.mac === "string" &&
      /^[\w-]{43}$/.test(s.mac),
  );
  const body = payload(s.account, s.issuer, s.iat, path);
  const now = seconds();
  check(s.iat <= now && now < s.iat + 300);
  return credentials(body, s);
}
function credentials(body, s) {
  const jwt = body + "." + s.mac;
  return {
    accessKeyId: s.issuer,
    secretAccessKey: createHash("sha256").update(jwt).digest("hex"),
    sessionToken: Buffer.from("jwt/" + jwt).toString("base64"),
  };
}

// Both protected jobs independently supply the workflow run and joint
// decision. Neither is trusted from the encrypted message.
function context(env, decision, lab) {
  const {
    GITHUB_RUN_ID: run,
    GITHUB_RUN_ATTEMPT: attempt,
    CLA_HANDOFF_KEY: key,
  } = env;
  check(
    attempt === "1" &&
      typeof run === "string" &&
      /^[1-9]\d{0,19}$/.test(run) &&
      typeof decision === "string" &&
      /^[a-f0-9]{64}$/.test(decision) &&
      typeof key === "string" &&
      /^[a-f0-9]{64}$/.test(key),
  );
  return {
    key: Buffer.from(key, "hex"),
    aad: Buffer.from(
      JSON.stringify([
        lab ? "kubecmdr/lab-session/v1" : "kubecmdr/order-session/v1",
        run,
        attempt,
        decision,
      ]),
    ),
  };
}

export function sealSession(env, decision) {
  return seal(env, decision);
}
function seal(env, decision, path) {
  const { key, aad } = context(env, decision, path);
  check(env.CLA_HANDOFF_KEY !== env.R2_SECRET_ACCESS_KEY);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(aad);
  const body = cipher.update(
    JSON.stringify(
      issue(
        env.R2_ACCOUNT_ID,
        env.R2_ACCESS_KEY_ID,
        env.R2_SECRET_ACCESS_KEY,
        path,
      ),
    ),
  );
  return Buffer.concat([
    nonce,
    body,
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}

export function openSession(env, decision) {
  return open(env, decision);
}
function open(env, decision, path) {
  const { key, aad } = context(env, decision, path);
  const text = env.CLA_SEALED_SESSION;
  check(
    !env.R2_ACCESS_KEY_ID &&
      !env.R2_SECRET_ACCESS_KEY &&
      !env.CLA_ORDER_SESSION &&
      typeof text === "string" &&
      text.length <= 1024,
  );
  const bytes = Buffer.from(text, "base64url");
  check(bytes.length > 28 && bytes.toString("base64url") === text);
  const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(aad);
  cipher.setAuthTag(bytes.subarray(-16));
  const clear = Buffer.concat([
    cipher.update(bytes.subarray(12, -16)),
    cipher.final(),
  ]);
  const session = {
    R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
    CLA_ORDER_SESSION: JSON.parse(clear.toString()),
  };
  if (path) return validate(session, path);
  orderCredentials(session);
  return session;
}

// Test credentials can only address one random rehearsal order object.
export function rehearsalCredentials(env, path) {
  check(
    env.CLA_REHEARSAL_BUCKET === "kubecmdr-cla-rehearsal" &&
      typeof path === "string" &&
      /^rehearsal\/[a-f0-9]{32}\/v1\/order\/[a-f0-9]{64}$/.test(path),
  );
  const s = issue(
    env.R2_ACCOUNT_ID,
    env.R2_ACCESS_KEY_ID,
    env.R2_SECRET_ACCESS_KEY,
    path,
  );
  return credentials(payload(s.account, s.issuer, s.iat, path), s);
}

function labPath(env) {
  check(
    env.CLA_REHEARSAL_BUCKET === "kubecmdr-cla-rehearsal" &&
      typeof env.binding === "string" &&
      /^[a-f0-9]{64}$/.test(env.binding),
  );
  return "rehearsal/" + env.binding.slice(0, 32) + "/v1/order/" + env.binding;
}
export function sealLab(env) {
  return seal(env, env.binding, labPath(env));
}
export function openLab(env) {
  return open(env, env.binding, labPath(env));
}
