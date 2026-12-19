// Only the manual rehearsal imports this file. No real GitHub identities or
// network requests. Exercise the same intake and signed coverage verifier.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { intakeAdapter } from "./cla-intake.mjs";
import { participationFixture } from "./fixtures.mjs";
import { privateReader } from "./cla-reader.mjs";
import { readCoverage } from "./cla-coverage.mjs";

export async function syntheticRoundTrip(store) {
  const record = {
    repoId: 1493706001,
    revision: "e".repeat(64),
    authorId: 42,
    commentId: 101,
    prNumber: 8,
    createdAt: 1800000000000,
    active: true,
    senderId: 42,
    nodeId: "IC_test",
  };
  const key = "1493706001/101";

  const terms = Buffer.from("synthetic");
  const revision = createHash("sha256").update(terms).digest("hex");
  const env = {
    GITHUB_EVENT_NAME: "issue_comment",
    GITHUB_REPOSITORY: "dadasco/kubecmdr",
    GITHUB_REPOSITORY_ID: String(record.repoId),
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_WORKFLOW_REF:
      "dadasco/kubecmdr/.github/workflows/cla.yml@refs/heads/main",
  };
  const root = "https://api.github.com/repos/dadasco/kubecmdr";
  const date = new Date(record.createdAt).toISOString().replace(".000", "");
  const user = { type: "User", id: 42 };
  const comment = {
    id: 101,
    user,
    node_id: "IC_test",
    created_at: date,
    updated_at: date,
    issue_url: root + "/issues/8",
    performed_via_github_app: null,
    body: "I agree to the kubecmdr CLA (SHA-256 " + revision + ").",
  };
  const event = {
    action: "created",
    repository: { id: record.repoId, full_name: env.GITHUB_REPOSITORY },
    issue: {
      number: 8,
      state: "open",
      pull_request: { url: root + "/pulls/8" },
    },
    sender: user,
    comment,
  };

  const notice = Buffer.from("synthetic notice");
  const now = () => record.createdAt;
  const effectiveAt = record.createdAt;
  const scope = {
    repoId: record.repoId,
    sourceRepoId: 2,
    prNumber: 8,
    headSha: "b".repeat(40),
    baseSha: "a".repeat(40),
  };
  // One synthetic commenter covers exactly one author. A second participant
  // must invalidate this grant even while the original comment remains live.
  const pr = participationFixture(date);
  pr.author.databaseId = user.id;
  pr.isDraft = false;
  pr.baseRefOid = scope.baseSha;
  pr.headRepository = { databaseId: scope.sourceRepoId };
  const { commit } = pr.commits.nodes[0];
  commit.message = "Synthetic change";
  commit.author.user.databaseId = user.id;
  commit.authors.nodes = [commit.author];
  commit.authors.totalCount = 1;
  commit.signature.signer.databaseId = user.id;
  const call = async (path, method, payload) =>
    payload?.variables?.number === 8
      ? {
          data: {
            repository: {
              databaseId: record.repoId,
              pullRequest: structuredClone(pr),
            },
          },
        }
      : path === "/graphql"
        ? {
            data: {
              node: {
                id: comment.node_id,
                body: comment.body,
                isMinimized: false,
                lastEditedAt: null,
                editor: null,
                author: { __typename: "User", databaseId: 42 },
                pullRequest: {
                  createdAt: date,
                  state: "OPEN",
                  closedAt: null,
                  mergedAt: null,
                  timelineItems: {
                    pageInfo: { hasNextPage: false },
                    nodes: [],
                  },
                  number: 8,
                  repository: { databaseId: record.repoId },
                },
              },
            },
          }
        : comment;
  const policy = {
    effectiveAt: effectiveAt - 1000,
    collectionAt: effectiveAt,
    revision,
    privacy: createHash("sha256").update(notice).digest("hex"),
  };
  const adapter = intakeAdapter({
    store,
    terms,
    notice,
    now,
    policy,
    call,
  });

  await adapter.handle(env, event);
  assert.deepEqual(await store.lookup(key), { ...record, revision });
  assert.equal(await store.insert(key, { ...record, revision }), false);

  // The test issuer signs a candidate receipt, never a production grant.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const decision = {
    ...scope,
    id: 42,
    organizationId: 7,
    revision,
    authorized: true,
    revoked: false,
    disputed: false,
    acceptedAt: record.createdAt,
    expiresAt: now() + 60000,
  };
  // Model the custodian here. The manual rehearsal separately exercises
  // a decision download and a concurrent withdrawal in its isolated prefix.
  const snapshot = {
    ...scope,
    complete: true,
    validUntil: now() + 60000,
    open: true,
    createdAt: record.createdAt,
    people: [{ id: 42, organizationId: 7 }],
    decisions: [
      {
        ...decision,
        commentId: 101,
        pendingAtAcceptance: true,
        acceptancePR: 8,
        grant: {
          ...decision,
          disputed: false,
          authorityVerified: true,
          representativeId: 81,
        },
      },
    ],
  };
  const bytes = () =>
    Buffer.from(
      JSON.stringify({
        domain: "kubecmdr/cla-decisions/v1",
        revision,
        privacy: policy.privacy,
        snapshot,
      }),
    );
  const approve = () => createHash("sha256").update(bytes()).digest("hex");
  let approvedDigest = approve();
  let remainingReads = Infinity;
  const provider = {
    publicKey,
    agreement: revision,
    effectiveAt,
    now,
    readComment: adapter.readComment,
    ...privateReader(scope, {
      store: { lookup: store.lookup },
      policy,
      terms,
      notice,
      now,
      call,
      encodedKey: privateKey
        .export({ format: "der", type: "pkcs8" })
        .toString("base64"),
      publicPin: publicKey
        .export({ format: "der", type: "spki" })
        .toString("base64"),
      currentCommit: Object.assign(async () => "a".repeat(40), {
        binding: () => "d".repeat(64),
      }),
      requireOpen: async (binding) =>
        --remainingReads >= 0 && binding === "d".repeat(64),
      currentDigest: async () => approvedDigest,
      readObject: async () => bytes(),
    }),
  };
  const receipts = await readCoverage(scope, provider);
  assert.equal(receipts[0].verified, true);
  assert.equal(receipts[0].grant.verified, true);
  pr.author.databaseId = 40;
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
  pr.author.databaseId = user.id;
  approvedDigest = null;
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
  snapshot.decisions[0].grant.disputed = true;
  approvedDigest = approve();
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
  snapshot.decisions[0].grant.disputed = false;
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
  approvedDigest = approve();
  assert.equal((await readCoverage(scope, provider))[0].verified, true);
  // The issuer can finish while the order closes. Never return the signed
  // result to the consumer if the final guard no longer allows it.
  remainingReads = 1;
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
  assert.equal(remainingReads, -1);
  // A separate marker check must still fail with a permissive test guard.
  remainingReads = Infinity;
  await adapter.handle(env, { ...event, action: "deleted" });
  assert.equal(await store.lookup(key), null);
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
}
