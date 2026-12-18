// Only the manual rehearsal imports this file. No real GitHub identities or
// network requests. Exercise the same intake and signed coverage verifier.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { intakeAdapter } from "./cla-intake.mjs";
import { participationFixture } from "./fixtures.mjs";
import { issueCoverage } from "./cla-issuer.mjs";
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
  const adapter = intakeAdapter({
    store,
    terms,
    notice,
    now,
    policy: {
      effectiveAt: effectiveAt - 1000,
      collectionAt: effectiveAt,
      revision,
      privacy: createHash("sha256").update(notice).digest("hex"),
    },
    call: async (path, method, payload) =>
      payload?.variables?.number === 8
        ? {
            data: {
              repository: {
                databaseId: record.repoId,
                pullRequest: participationFixture(date),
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
          : comment,
  });

  await adapter.handle(env, event);
  assert.deepEqual(await store.lookup(key), { ...record, revision });
  assert.equal(await store.insert(key, { ...record, revision }), false);

  // The test issuer signs a candidate receipt, never a production grant.
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const scope = {
    repoId: record.repoId,
    sourceRepoId: 2,
    prNumber: 8,
    headSha: "b".repeat(40),
    baseSha: "a".repeat(40),
  };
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
  const provider = {
    publicKey,
    agreement: revision,
    effectiveAt,
    now,
    readComment: adapter.readComment,
    request: (query) =>
      issueCoverage(query, {
        privateKey,
        agreement: revision,
        effectiveAt,
        collectionAt: effectiveAt,
        now,
        readComment: adapter.readComment,
        resolve: async () => ({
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
                authorityVerified: true,
                representativeId: 81,
              },
            },
          ],
        }),
      }),
  };
  const receipts = await readCoverage(scope, provider);
  assert.equal(receipts[0].verified, true);
  assert.equal(receipts[0].grant.verified, true);
  await adapter.handle(env, { ...event, action: "deleted" });
  assert.equal(await store.lookup(key), null);
  await assert.rejects(readCoverage(scope, provider), {
    message: "CLA coverage unavailable",
  });
}
