// Inputs are normalized by a trusted installation client, never the webhook.
const qualityDigest =
  "23025152fdd5fb5eb6ebd3871909c6785edb824743f3f319b9daf45ce0379019";
export const id = (n) => Number.isSafeInteger(n) && n > 0;
export function revision({ repoId, sourceRepoId, prNumber, headSha, baseSha }) {
  if (
    ![repoId, sourceRepoId, prNumber].every(id) ||
    ![headSha, baseSha].every(
      (v) => typeof v === "string" && /^[a-f0-9]{40}$/.test(v),
    )
  )
    throw Error("Invalid revision");
  return { repoId, sourceRepoId, prNumber, headSha, baseSha };
}
export const matches = (rev, evidence) =>
  Object.entries(rev).every(([key, value]) => evidence?.[key] === value);

export async function pages(client, repoId, prNumber, key) {
  let cursor = null;
  const seen = new Set(),
    items = [];
  do {
    const page = await client.page(repoId, prNumber, key, cursor);
    if (!Array.isArray(page?.items)) throw Error("Missing " + key);
    items.push(...page.items);
    cursor = page.next;
    if (cursor !== null && (!id(cursor) || seen.has(cursor)))
      throw Error("Invalid pagination for " + key);
    seen.add(cursor);
  } while (cursor !== null);
  return items;
}

export async function publish(client, rev, conclusion) {
  const check = {
    ...rev,
    appId: client.config.appId,
    name: "kubecmdr-policy",
    conclusion,
  };
  if (!id(check.appId) || !matches(check, await client.publish({ ...check })))
    throw Error("Unverified check publication");
}

function verifiedJobs(rev, run, jobs, issuer) {
  if (
    !id(issuer) ||
    run?.issuer !== issuer ||
    !matches(rev, run) ||
    run.verified !== true ||
    run.conclusion !== "success" ||
    !id(run.runId) ||
    !id(run.attempt) ||
    run.path !== ".github/workflows/quality.yml" ||
    run.digest !== qualityDigest ||
    run.event !== "pull_request" ||
    run.isolated !== true ||
    new Set(jobs.map((j) => j.id)).size !== jobs.length
  )
    return [];
  return jobs.every(
    (j) =>
      id(j.id) &&
      j.issuer === issuer &&
      j.runId === run.runId &&
      j.attempt === run.attempt,
  )
    ? jobs
    : [];
}

export async function snapshot(client, pr) {
  const rev = revision(pr);
  const { issuer, maintainerId, claRevision } = client.config;
  const fields = [
    "merged",
    "competing",
    "identities",
    "commits",
    "externalCoauthors",
    "objections",
    "reviews",
    "jobs",
  ];
  const state = { ...pr, automated: null, now: null };
  for (const key of fields)
    state[key] = await pages(client, rev.repoId, rev.prNumber, key);
  state.complete = pr.complete === true && pr.maintainerId === maintainerId;
  state.checks = verifiedJobs(rev, pr.run, state.jobs, issuer);
  state.cla = {
    enabled: !!claRevision,
    revision: claRevision,
    receipts: claRevision
      ? await pages(client, rev.repoId, rev.prNumber, "receipts")
      : [],
  };
  return state;
}
