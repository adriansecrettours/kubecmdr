import { readFile } from "node:fs/promises";
import { approved, opening, requireInvitation } from "./cla-activation.mjs";
import { participants } from "./cla-github.mjs";
import { checkMain, intakeAdapter } from "./cla-intake.mjs";
import { withStorage } from "./cla-storage.mjs";
import { request } from "./installation.mjs";
import { isDeepStrictEqual } from "node:util";

function check(ok) {
  if (!ok) throw Error("CLA readback unavailable.");
}

// Use the original event, never a dispatch input or a receipt from the writer.
// This proves one stored confirmation. It cannot issue a grant or sign coverage.
export async function readback(
  env,
  event,
  { call, store, terms, notice, record, now },
) {
  const { repository, issue, sender, comment } = event;
  const repo = "dadasco/kubecmdr";
  check(
    env.GITHUB_JOB === "verify" &&
      env.GITHUB_EVENT_NAME === "issue_comment" &&
      env.GITHUB_REPOSITORY === repo &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_WORKFLOW_REF ===
        repo + "/.github/workflows/cla.yml@refs/heads/main" &&
      event.action === "created" &&
      repository.id === 1493706001 &&
      repository.full_name === repo &&
      issue.state === "open" &&
      issue.pull_request.url ===
        "https://api.github.com/repos/" + repo + "/pulls/" + issue.number &&
      sender.type === "User" &&
      comment.user.type === "User" &&
      sender.id === comment.user.id &&
      comment.performed_via_github_app === null &&
      comment.created_at === comment.updated_at &&
      comment.issue_url ===
        "https://api.github.com/repos/" + repo + "/issues/" + issue.number &&
      opening(env.CLA_COLLECTION_ENABLED, terms, notice, record, now()),
  );
  await checkMain(env, call);
  const adapter = intakeAdapter({
    policy: approved,
    terms,
    notice,
    now,
    call,
    store: { lookup: store.lookup },
  });
  check(comment.body === adapter.sentence);
  const time = Date.parse(comment.created_at);
  const current = () => participants(call, issue.number, time);
  const source = await current();
  check(
    source.isDraft === false &&
      source.baseSha === env.GITHUB_SHA &&
      source.contributors.has(sender.id) &&
      source.contributors.size <= 100 &&
      !source.contributors.has(152498),
  );
  const verifyInvitation = () =>
    requireInvitation(
      call,
      {
        ...source,
        repoId: repository.id,
        prNumber: issue.number,
        base: "main",
        ready: true,
      },
      time,
    );
  const read = () =>
    adapter.readComment(sender.id, approved.revision, comment.id, issue.number);
  await verifyInvitation();
  const { original } = await read();
  check(original.nodeId === comment.node_id && original.createdAt === time);
  check(isDeepStrictEqual(await current(), source));
  await verifyInvitation();
  // A withdrawal while rechecking the source must also block readback.
  check(isDeepStrictEqual((await read()).original, original));
  await checkMain(env, call);
}

if (import.meta.main) {
  try {
    const env = process.env;
    check(env.GH_TOKEN);
    const call = (path, method = "GET", body) =>
      request("https://api.github.com" + path, env.GH_TOKEN, method, body);
    const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, "utf8"));
    const terms = await readFile("CLA.md"),
      notice = await readFile("docs/contributor-privacy.md"),
      record = await readFile("docs/cla-activation.md");
    await withStorage("reader", env, (store) =>
      readback(env, event, {
        call,
        store,
        terms,
        notice,
        record,
        now: Date.now,
      }),
    );
    console.log("Confirmation readback verified. No coverage issued.");
  } catch {
    console.error("CLA readback unavailable. Reconcile privately.");
    process.exitCode = 1;
  }
}
