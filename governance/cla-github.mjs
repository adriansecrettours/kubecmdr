// Only a trusted default-branch issue_comment job
// may supply the original creation event. Never use PR files or artifacts.
import { createHash } from "node:crypto";
import { id } from "./github.mjs";
import { checkComment } from "./cla-comment.mjs";

const repoId = 1493706001;
const repo = "dadasco/kubecmdr";
const root = "/repos/" + repo;
const url = "https://api.github.com" + root;
const query = `query($id:ID!){
  node(id:$id){... on IssueComment{
    id body isMinimized lastEditedAt editor{__typename}
    author{__typename ... on User{databaseId}}
    pullRequest{number repository{databaseId}
      createdAt state mergedAt closedAt
      timelineItems(first:100,itemTypes:[CLOSED_EVENT,REOPENED_EVENT,MERGED_EVENT]){
        pageInfo{hasNextPage}
        nodes{__typename ... on ClosedEvent{createdAt} ... on ReopenedEvent{createdAt} ... on MergedEvent{createdAt}}
      }
    }
  }}
}`;
function unavailable() {
  return Error("GitHub CLA evidence unavailable");
}
function requireMatch(ok) {
  if (!ok) throw unavailable();
}

// A reopened PR can be open at delivery but closed at confirmation.
function pendingAt(pr, acceptedAt, now) {
  function timestamp(value) {
    const time = Date.parse(value);
    requireMatch(
      id(time) &&
        time <= now &&
        new Date(time).toISOString().replace(".000", "") === value,
    );
    return time;
  }
  let previous = timestamp(pr.createdAt);
  requireMatch(previous <= acceptedAt);
  // GitHub's filtered timeline totalCount also includes unrelated events.
  const history = pr.timelineItems;
  requireMatch(
    history.pageInfo.hasNextPage === false &&
      Array.isArray(history.nodes) &&
      history.nodes.length <= 100,
  );
  let closed = null;
  let merged = null;
  let pending = true;
  for (const event of history.nodes) {
    const time = timestamp(event.createdAt);
    requireMatch(time >= previous && time !== acceptedAt);
    previous = time;
    if (event.__typename === "ReopenedEvent") {
      requireMatch(closed !== null && merged === null);
      closed = null;
    } else if (event.__typename === "ClosedEvent") {
      requireMatch(closed === null && (merged === null || merged === time));
      closed = time;
    } else {
      requireMatch(
        event.__typename === "MergedEvent" &&
          merged === null &&
          (closed === null || closed === time),
      );
      merged = time;
    }
    if (time < acceptedAt) pending = closed === null && merged === null;
  }
  requireMatch(
    pending && pr.state === (merged ? "MERGED" : closed ? "CLOSED" : "OPEN"),
  );
  requireMatch(
    (pr.mergedAt === null ? null : timestamp(pr.mergedAt)) === merged,
  );
  requireMatch(
    (pr.closedAt === null ? null : timestamp(pr.closedAt)) ===
      (closed ?? merged),
  );
}

// Fail closed if GitHub cannot return the complete contributor set.
// Participation establishes eligibility to confirm, never rights ownership.
const participationQuery = `query($number:Int!){
 repository(owner:"dadasco",name:"kubecmdr"){
   databaseId
   pullRequest(number:$number){
     number createdAt state isDraft baseRefName baseRefOid headRefOid headRepository{databaseId}
     author{__typename ... on User{databaseId}}
     commits(first:100){totalCount pageInfo{hasNextPage} nodes{commit{
       oid message author{user{databaseId}} committer{user{databaseId}}
       authors(first:100){totalCount pageInfo{hasNextPage} nodes{user{databaseId}}}
       signature{isValid state signer{databaseId}}
     }}}
   }
 }
}`;
function complete(connection) {
  requireMatch(
    connection.pageInfo.hasNextPage === false &&
      Array.isArray(connection.nodes) &&
      connection.nodes.length > 0 &&
      connection.nodes.length === connection.totalCount,
  );
  return connection.nodes;
}
export async function participants(
  call,
  prNumber,
  asOf,
  includeCommits = false,
) {
  const result = await call("/graphql", "POST", {
    query: participationQuery,
    variables: { number: prNumber },
  });
  const repository = result.data.repository;
  const pr = repository.pullRequest;
  requireMatch(
    !result.errors &&
      repository.databaseId === repoId &&
      pr.number === prNumber &&
      pr.state === "OPEN" &&
      pr.baseRefName === "main" &&
      id(asOf) &&
      id(Date.parse(pr.createdAt)) &&
      Date.parse(pr.createdAt) <= asOf &&
      pr.author.__typename === "User" &&
      id(pr.author.databaseId),
  );
  const contributors = new Set([pr.author.databaseId]);
  const commits = new Set();
  const committers = new Set();
  for (const { commit } of complete(pr.commits)) {
    const primary = commit.author.user.databaseId;
    requireMatch(
      typeof commit.oid === "string" &&
        /^[a-f0-9]{40}$/.test(commit.oid) &&
        !commits.has(commit.oid) &&
        id(primary) &&
        commit.signature.isValid === true &&
        commit.signature.state === "VALID" &&
        commit.signature.signer.databaseId === primary,
    );
    commits.add(commit.oid);
    committers.add(commit.committer?.user?.databaseId);
    const authors = complete(commit.authors).map((a) => a.user.databaseId);
    const trailers = commit.message.match(/co-authored-by\s*:/gi) ?? [];
    requireMatch(
      authors.every(id) &&
        authors[0] === primary &&
        new Set(authors).size === authors.length &&
        authors.length === 1 + trailers.length,
    );
    for (const account of authors) contributors.add(account);
  }
  requireMatch(commits.has(pr.headRefOid));
  return {
    contributors,
    ...(includeCommits ? { sourceCommits: [...commits], committers } : {}),
    createdAt: Date.parse(pr.createdAt),
    baseSha: pr.baseRefOid,
    headSha: pr.headRefOid,
    sourceRepoId: pr.headRepository?.databaseId,
    isDraft: pr.isDraft,
  };
}
export function requireFreshConfirmation(now, createdAt) {
  const time = now();
  requireMatch(
    id(createdAt) &&
      id(time) &&
      time >= createdAt &&
      time - createdAt <= 15 * 60 * 1000,
  );
}

export function githubAcceptance({
  terms,
  revision,
  effectiveAt,
  now,
  call,
  insert,
  lookup,
  invalidate,
  invitation,
}) {
  requireMatch(
    Buffer.isBuffer(terms) &&
      terms.length > 0 &&
      id(effectiveAt) &&
      createHash("sha256").update(terms).digest("hex") === revision,
  );
  const sentence = `I agree to the kubecmdr CLA (SHA-256 ${revision}).`;
  function key(commentId) {
    requireMatch(id(commentId));
    return repoId + "/" + commentId;
  }
  function normalize(comment, prNumber) {
    requireMatch(
      id(prNumber) &&
        id(comment.id) &&
        id(comment.user.id) &&
        comment.user.type === "User" &&
        comment.performed_via_github_app === null &&
        comment.issue_url === url + "/issues/" + prNumber &&
        comment.body === sentence &&
        comment.created_at === comment.updated_at &&
        typeof comment.node_id === "string" &&
        comment.node_id.length > 0,
    );
    requireMatch(
      typeof comment.created_at === "string" &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(comment.created_at),
    );
    const createdAt = Date.parse(comment.created_at);
    const time = now();
    requireMatch(
      id(time) &&
        id(createdAt) &&
        createdAt >= effectiveAt &&
        createdAt <= time,
    );
    return {
      repoId,
      prNumber,
      commentId: comment.id,
      authorId: comment.user.id,
      authorType: "User",
      isPullRequest: true,
      viaApp: false,
      createdAt,
      lastEditedAt: null,
      body: sentence,
    };
  }
  async function verify(record, authorId, digest, commentId, prNumber) {
    requireMatch(
      id(authorId) &&
        id(prNumber) &&
        id(commentId) &&
        record.active === true &&
        record.repoId === repoId &&
        record.revision === revision &&
        digest === revision &&
        record.authorId === authorId &&
        record.commentId === commentId &&
        record.prNumber === prNumber &&
        record.senderId === authorId,
    );
    const live = await call(root + "/issues/comments/" + commentId);
    const current = normalize(live, prNumber);
    requireMatch(live.node_id === record.nodeId);
    const result = await call("/graphql", "POST", {
      query,
      variables: { id: live.node_id },
    });
    const node = result.data.node;
    pendingAt(node.pullRequest, current.createdAt, now());
    requireMatch(
      !result.errors &&
        node.id === record.nodeId &&
        node.pullRequest.repository.databaseId === repoId &&
        node.pullRequest.number === prNumber &&
        node.author.__typename === "User" &&
        node.author.databaseId === authorId &&
        node.body === sentence &&
        node.isMinimized === false &&
        node.lastEditedAt === null &&
        node.editor === null,
    );
    // The private store only accepts validated creation events. Recover the
    // exact sentence from the approved digest without storing arbitrary text.
    const original = {
      ...record,
      action: "created",
      isPullRequest: true,
      authorType: "User",
      viaApp: false,
      lastEditedAt: null,
      body: sentence,
    };
    const pair = { original, current };
    checkComment(
      pair,
      {
        repoId,
        revision,
        id: authorId,
        commentId,
        acceptancePR: prNumber,
        acceptedAt: record.createdAt,
      },
      effectiveAt,
    );
    return pair;
  }
  return {
    sentence,
    async handle(env, event) {
      try {
        requireMatch(
          env.GITHUB_EVENT_NAME === "issue_comment" &&
            env.GITHUB_REPOSITORY === repo &&
            env.GITHUB_REPOSITORY_ID === String(repoId) &&
            env.GITHUB_REF === "refs/heads/main" &&
            env.GITHUB_RUN_ATTEMPT === "1" &&
            env.GITHUB_WORKFLOW_REF ===
              repo + "/.github/workflows/cla.yml@refs/heads/main",
        );
        const { action, repository, issue, sender, comment } = event;
        requireMatch(repository.id === repoId && repository.full_name === repo);
        if (!issue.pull_request) return;
        if (action === "edited" || action === "deleted") {
          // Even a moderator can delete a confirmation. Do not rely on the
          // sender, the replacement body or the PR still being open.
          await invalidate(key(comment.id));
          return;
        }
        requireMatch(action === "created");
        if (comment.body !== sentence) return;
        requireMatch(
          issue.state === "open" &&
            issue.pull_request.url === url + "/pulls/" + issue.number &&
            sender.type === "User" &&
            sender.id === comment.user.id,
        );
        const { authorId, commentId, prNumber, createdAt } = normalize(
          comment,
          issue.number,
        );
        requireFreshConfirmation(now, createdAt);
        const current = await participants(call, prNumber, createdAt);
        requireMatch(current.contributors.has(authorId));
        if (invitation) {
          requireMatch(
            current.contributors.size <= 100 &&
              !current.contributors.has(152498),
          );
          await invitation(
            {
              ...current,
              repoId,
              prNumber,
              ready: current.isDraft === false,
              base: "main",
            },
            createdAt,
          );
        }
        const record = {
          repoId,
          revision,
          authorId,
          commentId,
          prNumber,
          createdAt,
          active: true,
          senderId: sender.id,
          nodeId: comment.node_id,
        };
        await verify(record, authorId, revision, commentId, prNumber);
        requireFreshConfirmation(now, createdAt);
        requireMatch((await insert(key(commentId), record)) === true);
      } catch {
        throw unavailable();
      }
    },
    async readComment(authorId, digest, commentId, prNumber) {
      try {
        const original = await lookup(key(commentId));
        const pair = await verify(
          original,
          authorId,
          digest,
          commentId,
          prNumber,
        );
        // Catch withdrawals racing the two GitHub requests.
        const fresh = await lookup(key(commentId));
        requireMatch(
          fresh?.active === true &&
            Object.keys(original).every((k) => fresh[k] === original[k]),
        );
        return pair;
      } catch {
        throw unavailable();
      }
    },
  };
}
