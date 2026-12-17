// Synthetic identities and attestations for offline tests only.
function release() {
  return {
    npm: "0.2.0",
    lock: "0.2.0",
    lockRoot: "0.2.0",
    cargo: "0.2.0",
    cargoLock: "0.2.0",
    tauri: "0.2.0",
    changelog: "## Unreleased\nNew controls",
  };
}
function snapshot(authorId, prNumber, sourceRepoId) {
  const revision = {
    repoId: 1,
    sourceRepoId,
    prNumber,
    baseSha: "a".repeat(40),
    headSha: "b".repeat(40),
  };
  const success = { ...revision, verified: true, conclusion: "success" };
  return {
    ...revision,
    complete: true,
    now: 1800000000000,
    maintainerId: 10,
    base: "main",
    name: "feature/docs",
    merged: [],
    current: true,
    competing: [],
    identities: [10, 42, 43].map((id) => ({
      id,
      verified: true,
      type: "human",
      organizationId: null,
    })),
    approvedBots: [],
    authorId,
    externalCoauthors: [],
    commits: [
      {
        sha: revision.headSha,
        inherited: false,
        verified: true,
        authorId,
        coauthors: [],
      },
    ],
    checks: ["docs-release", "unit-tests", "dependencies"].map((name) => ({
      ...success,
      name,
    })),
    automated: { ...success, expiresAt: 1800000060000 },
    objections: [],
    reviews: [],
    cla: { enabled: false, revision: "e".repeat(64), receipts: [] },
    impact: {
      ...revision,
      maintainerId: 10,
      verified: true,
      documentation: "The existing guide covers this change.",
      visible: false,
    },
    release: { base: release(), head: release() },
  };
}
export const solo = snapshot(10, 12, 1);
export const externalApproved = snapshot(42, 13, 2);
externalApproved.reviews.push({
  ...externalApproved.automated,
  reviewerId: 10,
  state: "APPROVED",
  dismissed: false,
});
externalApproved.cla.enabled = true;
externalApproved.cla.receipts.push({
  repoId: externalApproved.repoId,
  sourceRepoId: externalApproved.sourceRepoId,
  prNumber: externalApproved.prNumber,
  baseSha: externalApproved.baseSha,
  headSha: externalApproved.headSha,
  verified: true,
  expiresAt: externalApproved.now + 60000,
  id: 42,
  organizationId: null,
  acceptedAt: externalApproved.now - 1000,
  disputed: false,
  revision: externalApproved.cla.revision,
  revoked: false,
  authorized: true,
});

export function commentFixture(authorId, revision) {
  const comment = {
    repoId: externalApproved.repoId,
    isPullRequest: true,
    prNumber: 8,
    commentId: 100 + authorId,
    authorId,
    authorType: "User",
    viaApp: false,
    createdAt: externalApproved.cla.receipts[0].acceptedAt,
    lastEditedAt: null,
    body: `I agree to the kubecmdr CLA (SHA-256 ${revision}).`,
  };
  return {
    original: { ...comment, action: "created", senderId: authorId },
    current: comment,
  };
}

export function participationFixture(date) {
  const actor = (databaseId) => ({ databaseId });
  const node = (databaseId) => ({ user: actor(databaseId) });
  const connection = (nodes) => ({
    nodes,
    totalCount: nodes.length,
    pageInfo: { hasNextPage: false },
  });
  const commit = {
    oid: "b".repeat(40),
    message: "Change\n\nCo-authored-by: Test <test@example.invalid>",
    author: node(41),
    authors: connection([node(41), node(42)]),
    signature: { isValid: true, state: "VALID", signer: actor(41) },
  };
  const pr = {
    number: 8,
    state: "OPEN",
    baseRefName: "main",
    createdAt: date,
    author: { __typename: "User", databaseId: 40 },
    headRefOid: commit.oid,
    commits: connection([{ commit }]),
  };
  return pr;
}
