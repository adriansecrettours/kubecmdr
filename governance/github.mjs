// Inputs are normalized by a trusted installation client, never the webhook.
const qualityDigest =
  "92d8704b35a602652fe1609da109ec5d2f7fddc467ba34ee8b22053aafdd187d";
const dependencyDigest =
  "f3b7cb1e821d1b07aed6c953c8506908482c1fa49db72e929e60a3fd2ccc69d9";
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

function verifiedJobs(rev, quality, dependencies, jobs, issuer) {
  function trusted(run, path, digest) {
    return (
      run?.issuer === issuer &&
      matches(rev, run) &&
      run.verified === true &&
      run.conclusion === "success" &&
      id(run.runId) &&
      id(run.attempt) &&
      run.path === path &&
      run.digest === digest &&
      run.event === "pull_request" &&
      run.isolated === true
    );
  }
  if (
    !id(issuer) ||
    !trusted(quality, ".github/workflows/quality.yml", qualityDigest) ||
    !trusted(
      dependencies,
      ".github/workflows/dependencies.yml",
      dependencyDigest,
    ) ||
    quality.runId === dependencies.runId ||
    new Set(jobs.map((j) => j.id)).size !== jobs.length
  )
    return [];
  for (const job of jobs) {
    const run = job.name === "dependencies" ? dependencies : quality;
    if (
      !id(job.id) ||
      job.issuer !== issuer ||
      job.runId !== run.runId ||
      job.attempt !== run.attempt
    )
      return [];
  }
  return jobs;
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
  const evidence = await client.evidence?.(pr);
  const state = { ...(evidence?.state ?? pr), automated: null, now: null };
  for (const key of fields)
    state[key] = evidence
      ? evidence.fields[key]
      : await pages(client, rev.repoId, rev.prNumber, key);
  state.complete =
    state.complete === true &&
    state.maintainerId === maintainerId &&
    issuer !== client.config.appId;
  state.checks = evidence?.laptop
    ? evidence.laptop.filter(
        (j) =>
          j.external === (state.integration !== undefined) &&
          (!state.integration ||
            (client.config.integrationReview === true &&
              client.config.collection === true &&
              matches(rev, state.integration.target) &&
              state.name ===
                "cla-integration/" + state.integration.source.prNumber)) &&
          matches(rev, j) &&
          id(j.runId) &&
          id(j.jobId) &&
          j.verified === true &&
          j.conclusion === "success",
      )
    : verifiedJobs(rev, state.run, state.dependencyRun, state.jobs, issuer);
  state.cla = {
    enabled: !!claRevision,
    revision: claRevision,
    receipts: claRevision
      ? await pages(client, rev.repoId, rev.prNumber, "receipts")
      : [],
  };
  return state;
}
