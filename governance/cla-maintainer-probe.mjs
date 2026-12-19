import { inspectDeployment } from "./cla-maintainer.mjs";
import { verifySignature, verifySnapshot } from "./cla-rule-proof.mjs";
import { id } from "./github.mjs";
import { request, requireEvidence as check } from "./installation.mjs";

// Exercise deployment binding only, on a PR already merged at the current
// tip. This job has no installation key and cannot submit a merge.
export async function probe(env, api) {
  const n = Number(env.PR);
  check(
    id(n) &&
      String(n) === env.PR &&
      typeof env.HEAD_SHA === "string" &&
      /^[a-f0-9]{40}$/.test(env.HEAD_SHA),
  );
  const pr = await api("pulls/" + n);
  check(
    pr.number === n &&
      pr.merged === true &&
      pr.state === "closed" &&
      pr.user.id === 152498 &&
      pr.base.ref === "main" &&
      pr.base.repo.id === 1493706001 &&
      pr.head.repo.id === 1493706001 &&
      pr.head.sha === env.HEAD_SHA &&
      pr.merge_commit_sha === env.GITHUB_SHA,
  );
  await inspectDeployment(api, env, {
    prNumber: n,
    baseSha: env.GITHUB_SHA,
    headSha: pr.head.sha,
  });
  const main = await api("commits/main");
  check(
    main.sha === pr.merge_commit_sha &&
      main.parents.length === 2 &&
      main.parents[1].sha === pr.head.sha &&
      main.commit.verification.verified === true,
  );
}
if (import.meta.main) {
  try {
    const env = process.env;
    const api = (path) =>
      request(
        "https://api.github.com/repos/dadasco/kubecmdr/" + path,
        process.env.GH_TOKEN,
        "GET",
      );
    const keys = await request(
      "https://api.github.com/users/astachowiak/gpg_keys",
      env.GH_TOKEN,
      "GET",
    );
    await verifySnapshot(
      api,
      {
        prNumber: Number(env.PR),
        baseSha: env.GITHUB_SHA,
        headSha: env.HEAD_SHA,
      },
      Number(env.RULE_ISSUED),
      (m) => verifySignature(m, env.RULE_PROOF, keys),
    );
    await probe(env, api);
    console.log(
      "Verified signed administrator snapshot against current rules.",
    );
    console.log(
      "Verified the read-only deployment approval and merged revision.",
    );
  } catch {
    console.error("Maintainer deployment unverified.");
    process.exitCode = 1;
  }
}
