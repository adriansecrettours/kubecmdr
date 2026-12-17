import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { declaration } from "../governance/declaration.mjs";
import { connectorEvidence } from "../governance/connector.mjs";
import { nativeInfo } from "../governance/installation.mjs";
import { revision } from "../governance/github.mjs";
import { templates } from "../governance/prepare.mjs";
import { checkRelease, releaseSnapshot } from "./release.mjs";

const { config } = templates();
const sha = (value) =>
  typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
function requireProof(ok, message) {
  if (!ok) throw Error(message);
}

export async function verifyCandidate(read, candidate, connector) {
  requireProof(sha(candidate), "Supply the exact candidate SHA");
  const repo = read("");
  requireProof(
    repo.id === config.repoId &&
      repo.owner?.id === config.organizationId &&
      repo.default_branch === "main",
    "Wrong repository",
  );
  const main = () => {
    const branch = read("branches/main");
    requireProof(
      branch.protected === true && branch.commit.sha === candidate,
      "Require current protected main",
    );
  };
  main();
  const merge = read("commits/" + candidate);
  requireProof(
    merge.sha === candidate &&
      merge.commit.verification.verified === true &&
      merge.parents.length === 2,
    "Require a verified merge commit",
  );
  const [base, head] = merge.parents.map((x) => x.sha);
  requireProof(
    sha(base) && sha(head) && base !== head,
    "Invalid merge parents",
  );
  const prs = read("commits/" + candidate + "/pulls?per_page=100");
  requireProof(
    prs.length === 1 &&
      Number.isSafeInteger(prs[0].number) &&
      prs[0].number > 0,
    "Require one associated PR",
  );
  const pr = read("pulls/" + prs[0].number);
  requireProof(
    pr.number === prs[0].number &&
      pr.merged === true &&
      pr.merge_commit_sha === candidate &&
      pr.base.ref === "main" &&
      pr.base.sha === base &&
      pr.base.repo.id === config.repoId &&
      pr.head.repo?.id === config.repoId &&
      pr.head.sha === head &&
      pr.user.id === config.maintainerId,
    "Require the merged maintainer PR",
  );
  const signed = read("commits/" + head);
  requireProof(
    signed.sha === head &&
      signed.commit.verification.verified === true &&
      signed.author?.id === config.maintainerId &&
      signed.committer?.id === config.maintainerId &&
      signed.commit.tree.sha === merge.commit.tree.sha &&
      sha(merge.commit.tree.sha),
    "Merged tree must match the signed PR head",
  );
  const checks = read(
    "commits/" + head + "/check-runs?filter=latest&per_page=100",
  );
  requireProof(
    Array.isArray(checks.check_runs) &&
      checks.total_count === checks.check_runs.length,
    "Incomplete check evidence",
  );
  const receipt = revision({
    repoId: config.repoId,
    sourceRepoId: config.repoId,
    prNumber: pr.number,
    headSha: head,
    baseSha: base,
  });
  const { engine } = declaration(
    receipt,
    config.maintainerId,
    signed.commit.message,
  );
  const required = [
    "kubecmdr-policy",
    "laptop/dependencies",
    "laptop/docs-release",
    "laptop/unit-tests",
  ];
  if (engine === "native") {
    requireProof(typeof pr.merged_at === "string", "Missing merge time");
    await connectorEvidence(connector, receipt, pr.merged_at);
  } else {
    required.push("OpenAI review");
  }
  for (const name of required) {
    const matches = checks.check_runs.filter((x) => x.name === name);
    const [row] = matches;
    requireProof(
      matches.length === 1 &&
        row.app?.id === config.appId &&
        row.head_sha === head &&
        (name === "OpenAI review" ||
          row.external_id === JSON.stringify(receipt)) &&
        row.status === "completed" &&
        row.conclusion === "success" &&
        Date.parse(row.completed_at) <= Date.parse(pr.merged_at),
      "Missing trusted pre-merge check: " + name,
    );
  }
  main();
  return { candidate, pr: pr.number, head };
}

export function verifyTag(read, tag, object, commit) {
  requireProof(
    sha(object) && sha(commit) && object !== commit,
    "Require an annotated tag",
  );
  const ref = read("git/ref/tags/" + encodeURIComponent(tag));
  requireProof(
    ref.ref === "refs/tags/" + tag &&
      ref.object.type === "tag" &&
      ref.object.sha === object,
    "Remote tag differs from checkout",
  );
  const signed = read("git/tags/" + object);
  requireProof(
    signed.sha === object &&
      signed.tag === tag &&
      signed.object.type === "commit" &&
      signed.object.sha === commit &&
      signed.verification?.verified === true,
    "Require a verified signed tag directly on the release commit",
  );
}

function get(path) {
  const endpoint = "repos/dadasco/kubecmdr" + (path ? "/" + path : "");
  return JSON.parse(
    execFileSync(
      "gh",
      ["api", "--hostname", "github.com", "--method", "GET", endpoint],
      { encoding: "utf8", timeout: 30000, maxBuffer: 8_000_000 },
    ),
  );
}
// Use the same read-only GraphQL query as the policy App. Pass node IDs
// on stdin and never interpolate review content into a shell command.
get.nativeInfo = (number, ids) =>
  nativeInfo(
    (_path, _method, body) =>
      JSON.parse(
        execFileSync(
          "gh",
          ["api", "--hostname", "github.com", "graphql", "--input", "-"],
          {
            input: JSON.stringify(body),
            encoding: "utf8",
            timeout: 30000,
            maxBuffer: 8_000_000,
          },
        ),
      ),
    number,
    ids,
  );

if (import.meta.main) {
  const {
    values: { candidate, tag },
  } = parseArgs({
    options: { candidate: { type: "string" }, tag: { type: "string" } },
  });
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const head = git("rev-parse", "HEAD").trim();
  const snapshot = releaseSnapshot((path) =>
    git("cat-file", "blob", head + ":" + path),
  );
  const version = "v" + snapshot.npm;
  requireProof(
    (candidate !== undefined) !== (tag !== undefined),
    "Specify --candidate SHA or --tag TAG",
  );
  const errors = checkRelease(snapshot, snapshot, {
    tag: tag ?? version,
    onMain: true,
  });
  requireProof(!errors.length, errors.join("\n"));
  if (candidate !== undefined) {
    requireProof(head === candidate, "Candidate must equal HEAD");
    console.log(
      JSON.stringify({
        ...(await verifyCandidate(get, candidate, get)),
        version,
      }),
    );
  } else {
    const object = git("rev-parse", "--verify", "refs/tags/" + tag).trim();
    verifyTag(get, tag, object, head);
    if (process.env.GITHUB_EVENT_NAME === "push")
      requireProof(
        get("branches/main").commit.sha === head,
        "A new tag must match the main tip",
      );
  }
}
