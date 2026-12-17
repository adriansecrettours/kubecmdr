// Run only from a reviewed, locally pinned copy outside any PR checkout.
import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { verifyRules } from "../.github/laptop-ci.mjs";
import { declaration } from "./declaration.mjs";
import { revision } from "./github.mjs";
import { requireEvidence as verify } from "./installation.mjs";
import { laptopEvidence, privateId } from "./laptop.mjs";

const owner = 152498;
const repo = 1493706001;
const query = `query($number:Int!){
 viewer{databaseId}
 repository(owner:"dadasco", name:"kubecmdr"){
  databaseId defaultBranchRef{name target{oid}}
  pullRequest(number:$number){
   id number state isDraft mergeable baseRefName baseRefOid headRefOid
   author{...on User{databaseId}} headRepository{databaseId}
   commits(first:100){totalCount pageInfo{hasNextPage} nodes{commit{
    oid message author{user{databaseId}} committer{user{databaseId}}
    signature{__typename state isValid signer{databaseId} ...on GpgSignature{keyId}}
   }}}
   timelineItems(first:100,itemTypes:[PULL_REQUEST_COMMIT,ISSUE_COMMENT,COMMENT_DELETED_EVENT,HEAD_REF_FORCE_PUSHED_EVENT,BASE_REF_CHANGED_EVENT,HEAD_REF_DELETED_EVENT,HEAD_REF_RESTORED_EVENT]){
    pageInfo{hasNextPage}
    nodes{__typename ...on PullRequestCommit{commit{oid}} ...on IssueComment{lastEditedAt author{...on Bot{id}} editor{...on Bot{id}} body}}
   }
  }
 }
}`;

const connector = "BOT_kgDOC98s_g";

function previousSummary(event, commits, index) {
  // GitHub keeps the original timeline position when Codex updates its summary.
  // Only a connector edit may refer to a later commit, never the current head.
  if (index === 0) return false;
  const edited = event.lastEditedAt !== null;
  if (edited && event.editor?.id !== connector) return false;
  const prior = commits.slice(0, edited ? -1 : index);
  const [header, line] = event.body.split("\n", 2);
  if (header !== "<!-- codex-pull-request-review-summary -->") return false;
  const match = /^<!-- codex-review-state:v1 (.+) -->$/.exec(line);
  if (!match) return false;
  const { code_review: code, security_review: security } = JSON.parse(match[1]);
  return (
    code.status === "completed" &&
    prior.some((c) => c.oid === code.commit_sha) &&
    (security.status === null ||
      (security.status === "completed" &&
        security.commit_sha === code.commit_sha))
  );
}

export function eligible({ viewer, repository: r }, number, key) {
  const p = r.pullRequest;
  verify(
    viewer.databaseId === owner &&
      r.databaseId === repo &&
      p.headRepository.databaseId === repo &&
      p.number === number &&
      p.state === "OPEN" &&
      p.isDraft === false &&
      p.author.databaseId === owner &&
      p.baseRefName === "main" &&
      r.defaultBranchRef.name === "main" &&
      r.defaultBranchRef.target.oid === p.baseRefOid &&
      p.mergeable === "MERGEABLE",
  );
  const rev = revision({
    repoId: repo,
    sourceRepoId: repo,
    prNumber: number,
    baseSha: p.baseRefOid,
    headSha: p.headRefOid,
  });
  const commits = p.commits.nodes.map((x) => x.commit);
  verify(
    /^[A-F0-9]{16}$/.test(key) &&
      p.commits.pageInfo.hasNextPage === false &&
      commits.length === p.commits.totalCount &&
      commits.at(-1)?.oid === rev.headSha,
  );
  for (const c of commits) {
    verify(
      c.author.user.databaseId === owner &&
        c.committer.user.databaseId === owner &&
        c.signature.__typename === "GpgSignature" &&
        c.signature.keyId === key &&
        c.signature.signer.databaseId === owner &&
        c.signature.isValid === true &&
        c.signature.state === "VALID" &&
        !/co-authored-by\s*:/i.test(c.message),
    );
  }
  const message = commits.at(-1).message;
  const requests = message
    .split(/\r?\n/)
    .filter((l) => /^\s*Review-Request\s*:/i.test(l));
  verify(
    requests.length === 1 &&
      requests[0] === "Review-Request: " + number &&
      declaration(rev, owner, message).engine === "native",
  );
  // Require an unambiguous timeline with room for the request, summary and receipt.
  // A comment after the head may already have launched a review.
  const history = p.timelineItems;
  verify(
    history.pageInfo.hasNextPage === false &&
      history.nodes.length <= 97 &&
      history.nodes.at(-1).__typename === "PullRequestCommit",
  );
  let index = 0;
  for (const e of history.nodes) {
    if (e.__typename === "PullRequestCommit")
      verify(e.commit.oid === commits[index++].oid);
    else
      verify(
        e.__typename === "IssueComment" &&
          (e.author?.id === connector &&
          e.body.startsWith("<!-- codex-pull-request-review-summary")
            ? previousSummary(e, commits, index)
            : e.lastEditedAt === null),
      );
  }
  verify(index === commits.length);
  return rev;
}

export async function requestOnce(dir, number, key, io) {
  const rev = eligible(await io.read(number), number, key);
  const marker = join(dir, rev.headSha);
  if (existsSync(marker)) return;
  await io.check(rev);
  const live = eligible(await io.read(number), number, key);
  verify(live.headSha === rev.headSha && live.baseSha === rev.baseSha);
  // Atomic reservation before the only POST. Keep it even after a timeout.
  try {
    mkdirSync(marker, { mode: 0o700 });
  } catch (error) {
    if (error.code === "EEXIST") return;
    throw error;
  }
  await io.post(number);
}

function gh(endpoint, body) {
  return JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        endpoint,
        ...(body ? ["--input", "-"] : []),
      ],
      {
        input: body ? JSON.stringify(body) : undefined,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 30000,
        maxBuffer: 16000000,
      },
    ),
  );
}
const root = "repos/dadasco/kubecmdr/";
export function readRequest(number) {
  const result = gh("graphql", { query, variables: { number } });
  verify(!result.errors);
  return result.data;
}

async function check(rev) {
  verifyRules(gh(root + "rulesets/29527607"));
  for (const name of ["OPENAI_REVIEW_ENABLED", "NATIVE_REVIEW_ENABLED"])
    verify(gh(root + "actions/variables/" + name).value === "true");
  const compare = gh(root + "compare/" + rev.baseSha + "..." + rev.headSha);
  verify(
    compare.status === "ahead" && compare.merge_base_commit.sha === rev.baseSha,
  );
  await laptopEvidence((p) => gh("repositories/" + privateId + "/" + p), rev);
}

if (import.meta.main) {
  const [mode, dir, key] = process.argv.slice(2);
  verify(mode === "--send" && dir && key);
  const list = gh(root + "pulls?state=open&per_page=100");
  verify(Array.isArray(list) && list.length < 100);
  for (const p of list) {
    if (
      p.draft !== false ||
      p.user.id !== owner ||
      p.head.repo?.id !== repo ||
      p.base.ref !== "main"
    )
      continue;
    if (existsSync(join(dir, p.head.sha))) continue;
    try {
      await requestOnce(dir, p.number, key, {
        read: readRequest,
        check,
        post(number) {
          const comment = gh(root + "issues/" + number + "/comments", {
            body: "@codex review",
          });
          verify(comment.user.id === owner && comment.body === "@codex review");
          console.log("Requested review", number, comment.id);
        },
      });
    } catch {
      console.error("Skipped or uncertain request", p.number);
    }
  }
}
