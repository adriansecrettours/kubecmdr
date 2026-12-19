import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { githubAcceptance, requireFreshConfirmation } from "./cla-github.mjs";
import { withStorage } from "./cla-storage.mjs";
import { request } from "./installation.mjs";

// A separate protected change must pin both final documents after clearance.
// No secret, workflow dispatch or repository variable can override this.
const approved = null;
function requireValid(value) {
  if (!value) throw Error("CLA intake unavailable.");
}
// These texts defer to the closed activation record. Remove the pins only
// when a protected activation change binds both hashes and both UTC times.
const suspendedDocuments = new Set([
  "8b0cb1dc5e8f7586646bf37f4ebf79cd8dd79331abeae9883249a1f41cc5987c",
  "01847b7824ed50d279b8091949a31aaf9e65810a6003396927faae8593ddb98a",
  "dbdbabd0067239cd49bde9688d5f403434a6492c3f23e0809eae41891fa5d4bc",
]);

export function approvedDocuments(policy, terms, notice, time) {
  requireValid(
    Number.isSafeInteger(time) &&
      Number.isSafeInteger(policy?.effectiveAt) &&
      policy.effectiveAt > 0 &&
      Number.isSafeInteger(policy.collectionAt) &&
      policy.collectionAt >= policy.effectiveAt &&
      policy.collectionAt <= time,
  );
  for (const [bytes, hash] of [
    [terms, policy.revision],
    [notice, policy.privacy],
  ]) {
    requireValid(
      Buffer.isBuffer(bytes) &&
        bytes.length > 0 &&
        !suspendedDocuments.has(hash) &&
        createHash("sha256").update(bytes).digest("hex") === hash &&
        !/\bdraft\b|assent is disabled|no effective date|collection is closed/i.test(
          bytes.toString(),
        ),
    );
  }
  // Use the stricter threshold on both original delivery and later reads.
  return { terms, revision: policy.revision, effectiveAt: policy.collectionAt };
}

export function intakeAdapter({ policy, terms, notice, now, call, store }) {
  const documents = approvedDocuments(policy, terms, notice, now());
  return githubAcceptance({ ...store, ...documents, now, call });
}

async function checkMain(env, call) {
  const main = await call("/repos/dadasco/kubecmdr/branches/main");
  requireValid(
    typeof env.GITHUB_SHA === "string" &&
      /^[a-f0-9]{40}$/.test(env.GITHUB_SHA) &&
      main.protected === true &&
      main.commit.sha === env.GITHUB_SHA &&
      env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA,
  );
}

// Only compensate a confirmed new insert. A duplicate may be a valid prior
// confirmation. Ambiguous writes require private reconciliation.
export function guardCreation(store, env, call, now) {
  return {
    ...store,
    async insert(key, value) {
      async function current() {
        await checkMain(env, call);
        requireFreshConfirmation(now, value.createdAt);
      }
      await current();
      if ((await store.insert(key, value)) !== true) return false;
      try {
        await current();
      } catch {
        await store.invalidate(key);
        throw Error("CLA intake unavailable.");
      }
      return true;
    },
  };
}

export function requireIntakeAction(enabled, action) {
  requireValid(
    action === "edited" ||
      action === "deleted" ||
      (action === "created" && enabled === "true"),
  );
}

async function intake(env) {
  requireValid(
    approved &&
      env.GH_TOKEN &&
      env.GITHUB_EVENT_NAME === "issue_comment" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_RUN_ATTEMPT === "1",
  );
  const call = (path, method = "GET", body) =>
    request("https://api.github.com" + path, env.GH_TOKEN, method, body);
  await checkMain(env, call);
  const terms = await readFile("CLA.md");
  const notice = await readFile("docs/contributor-privacy.md");
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
  requireIntakeAction(env.CLA_COLLECTION_ENABLED, event.action);
  await withStorage("intake", env, async (store) => {
    const adapter = intakeAdapter({
      policy: approved,
      terms,
      notice,
      now: Date.now,
      call,
      store: guardCreation(store, env, call, Date.now),
    });
    await adapter.handle(env, event);
  });
}
if (import.meta.main) {
  try {
    await intake(process.env);
  } catch {
    console.error("CLA intake unavailable.");
    process.exitCode = 1;
  }
}
