import { participants } from "./cla-github.mjs";
import { fingerprint } from "./cla-rule-proof.mjs";
import { id, revision } from "./github.mjs";
import { approved } from "./cla-activation.mjs";
import { connectorEvidence } from "./connector.mjs";
import { attachReviewReads } from "./installation.mjs";
import { integrationProvenance, linkedAuthor } from "./cla-integration.mjs";

const root = "/repos/dadasco/kubecmdr/";
const repo = 1493706001;
function check(value) {
  if (!value) throw Error("Source verification unavailable");
}

// GitHub returns reviews chronologically. Comments and dismissed reviews
// carry no decision and cannot resolve someone else's objection.
function noOutstandingRequests(reviews) {
  const objections = new Set();
  for (const { user, state } of reviews) {
    check(id(user.id));
    if (state === "CHANGES_REQUESTED") objections.add(user.id);
    else if (state === "APPROVED") objections.delete(user.id);
    else check(["COMMENTED", "DISMISSED", "PENDING"].includes(state));
  }
  return objections.size === 0;
}

const query = `query($head:GitObjectID!,$number:Int!){
 repository(owner:"dadasco",name:"kubecmdr"){
  databaseId
  pullRequest(number:$number){ timelineItems(first:1,itemTypes:[BASE_REF_CHANGED_EVENT,HEAD_REF_FORCE_PUSHED_EVENT,HEAD_REF_DELETED_EVENT,HEAD_REF_RESTORED_EVENT]){nodes{__typename} pageInfo{hasNextPage}} }
  object(oid:$head){...on Commit{
   oid message tree{oid}
   author{user{databaseId}} committer{user{databaseId}}
   signature{__typename state isValid signer{databaseId} ...on GpgSignature{keyId}}
   parents(first:3){totalCount nodes{oid}}
  }}
 }
}`;
async function signed(call, head, number) {
  check(typeof head === "string" && /^[a-f0-9]{40}$/.test(head));
  const result = await call("/graphql", "POST", {
    query,
    variables: { head, number },
  });
  const r = result.data.repository;
  const c = r.object,
    s = c.signature;
  check(
    !result.errors &&
      r.databaseId === repo &&
      Array.isArray(r.pullRequest.timelineItems.nodes) &&
      r.pullRequest.timelineItems.nodes.length === 0 &&
      r.pullRequest.timelineItems.pageInfo.hasNextPage === false &&
      c.oid === head &&
      c.parents.nodes.length === c.parents.totalCount &&
      s.__typename === "GpgSignature" &&
      s.state === "VALID" &&
      s.isValid === true &&
      s.keyId === fingerprint.slice(-16),
  );
  return {
    sha: head,
    tree: c.tree.oid,
    parents: c.parents.nodes.map((p) => p.oid),
    message: c.message,
    verified: true,
    signerId: s.signer.databaseId,
    authorId: c.author.user.databaseId,
    committerId: c.committer.user.databaseId,
  };
}

// A deployment pins two revisions. Never follow URLs supplied by a PR.
// The latest review must cover the exact head, with no truncation or later
// retargeting. The verifier also requires that main is an ancestor of the fork.
export function liveSource(call, source, target, now = Date.now) {
  const from = revision(source),
    to = revision(target);
  const start = now();
  const pull = async (scope) => {
    const p = await call(root + "pulls/" + scope.prNumber);
    check(
      p.number === scope.prNumber &&
        p.state === "open" &&
        p.draft === false &&
        p.merged === false &&
        p.user.type === "User" &&
        p.base.ref === "main" &&
        p.base.repo.id === repo &&
        p.base.sha === scope.baseSha &&
        p.head.repo.id === scope.sourceRepoId &&
        p.head.sha === scope.headSha,
    );
    return p;
  };
  return async () => {
    const [a, b, set, main, compare, original, request, reviews] =
      await Promise.all([
        pull(from),
        pull(to),
        participants(call, from.prNumber, now(), true),
        call(root + "branches/main"),
        call(
          root +
            "compare/" +
            from.baseSha +
            "..." +
            from.headSha +
            "?per_page=1",
        ),
        call(root + "commits/" + from.headSha),
        signed(call, to.headSha, to.prNumber),
        call(root + "pulls/" + from.prNumber + "/reviews?per_page=100"),
      ]);
    check(
      main.protected === true &&
        set.createdAt >= approved.collectionAt &&
        !set.isDraft &&
        set.headSha === from.headSha &&
        set.baseSha === from.baseSha &&
        set.sourceRepoId === from.sourceRepoId &&
        original.sha === from.headSha &&
        compare.merge_base_commit.sha === from.baseSha &&
        Array.isArray(reviews) &&
        reviews.length < 100 &&
        request.parents.length === 1,
    );
    const review = reviews.filter((r) => r.user.id === 152498).at(-1);
    const linked = set.contributors.has(linkedAuthor);
    let evidence;
    if (linked) {
      // Never count a second account as independent human approval.
      check(
        a.user.id === linkedAuthor &&
          a.head.repo.owner?.type === "User" &&
          a.head.repo.owner.id === linkedAuthor &&
          set.contributors.size === 1 &&
          set.committers.size === 1 &&
          set.committers.has(linkedAuthor) &&
          noOutstandingRequests(reviews),
      );
      const api = attachReviewReads((path) => call(root + path), call, repo);
      evidence = {
        state: "CODEX_VERIFIED",
        native: await connectorEvidence(api, to),
      };
    } else {
      const submitted = Date.parse(review.submitted_at);
      check(
        id(review.id) &&
          review.user.type === "User" &&
          review.state === "APPROVED" &&
          review.commit_id === from.headSha &&
          submitted >= set.createdAt &&
          submitted <= start,
      );
      evidence = {
        reviewId: review.id,
        reviewerId: review.user.id,
        state: review.state,
      };
    }
    const data = {
      source: { ...from },
      target: { ...to },
      sourceOpen: true,
      targetOpen: true,
      sourceAuthor: a.user.id,
      ...(linked
        ? { forkOwner: a.head.repo.owner.id, committers: set.committers }
        : {}),
      targetAuthor: b.user.id,
      targetBranch: b.head.ref,
      main: main.commit.sha,
      contributors: set.contributors,
      sourceCommits: set.sourceCommits,
      sourceTree: original.commit.tree.sha,
      sourceComparison: {
        status: compare.status,
        mergeBase: compare.merge_base_commit.sha,
      },
      request,
      wrapper: await signed(call, request.parents[0], from.prNumber),
      approval: {
        ...from,
        ...evidence,
        dismissed: false,
        expiresAt: start + 60000,
      },
    };
    integrationProvenance(data, now());
    return data;
  };
}
