import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { githubAcceptance, requireFreshConfirmation } from "./cla-github.mjs";
import { withStorage } from "./cla-storage.mjs";
import { request } from "./installation.mjs";

import { approved, opening, requireInvitation } from "./cla-activation.mjs";
function requireValid(value) {
  if (!value) throw Error("CLA intake unavailable.");
}
const obsoletePrivacy =
  "01847b7824ed50d279b8091949a31aaf9e65810a6003396927faae8593ddb98a";
export function approvedDocuments(policy, terms, notice, time) {
  requireValid(
    Number.isSafeInteger(time) &&
      Number.isSafeInteger(policy?.effectiveAt) &&
      policy.effectiveAt > 0 &&
      Number.isSafeInteger(policy.collectionAt) &&
      policy.collectionAt >= policy.effectiveAt &&
      policy.collectionAt <= time,
  );
  if (
    [policy.revision, policy.privacy].some(
      (h) => h === approved.revision || h === approved.privacy,
    )
  ) {
    requireValid(
      Object.entries(approved).every(([key, v]) => policy[key] === v),
    );
  }
  for (const [bytes, hash] of [
    [terms, policy.revision],
    [notice, policy.privacy],
  ]) {
    requireValid(
      Buffer.isBuffer(bytes) &&
        bytes.length > 0 &&
        hash !== obsoletePrivacy &&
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
  return githubAcceptance({
    ...store,
    ...documents,
    now,
    call,
    invitation:
      documents.revision === approved.revision
        ? async (pr, acceptedAt) => requireInvitation(call, pr, acceptedAt)
        : undefined,
  });
}

export async function checkMain(env, call) {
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
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
  requireIntakeAction(env.CLA_COLLECTION_ENABLED, event.action);
  // No pre-opening comment can be a confirmation. Unknown timestamps
  // still take the conservative withdrawal path.
  if (
    event.action !== "created" &&
    (Date.now() < approved.collectionAt ||
      Date.parse(event.comment?.created_at) < approved.collectionAt)
  )
    return;
  await checkMain(env, call);
  const terms = await readFile("CLA.md");
  const notice = await readFile("docs/contributor-privacy.md");
  if (event.action === "created")
    requireValid(
      opening(
        env.CLA_COLLECTION_ENABLED,
        terms,
        notice,
        await readFile("docs/cla-activation.md"),
        Date.now(),
      ),
    );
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
