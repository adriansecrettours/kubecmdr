import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readCoverage } from "./cla-coverage.mjs";
import { issueCoverage, coverageResolver } from "./cla-issuer.mjs";
import { commentFixture, participationFixture } from "./fixtures.mjs";
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const scope = {
  repoId: 1493706001,
  sourceRepoId: 2,
  prNumber: 8,
  headSha: "b".repeat(40),
  baseSha: "a".repeat(40),
};
const agreement = "d".repeat(64);
const now = () => 1800000000000;
function fixture() {
  const common = {
    ...scope,
    revision: agreement,
    id: 42,
    authorized: true,
    disputed: false,
    revoked: false,
    acceptedAt: now() - 500,
    expiresAt: now() + 40000,
    organizationId: 7,
  };
  const grant = {
    ...common,
    authorityVerified: true,
    representativeId: 81,
    expiresAt: now() + 25000,
  };
  const person = {
    ...common,
    pendingAtAcceptance: true,
    acceptancePR: 8,
    commentId: 142,
    grant,
  };
  const snapshot = {
    ...scope,
    complete: true,
    validUntil: now() + 60000,
    open: true,
    createdAt: now() - 1000,
    people: [{ id: 42, organizationId: 7 }],
    decisions: [person],
  };
  const readComment = async (id, rev) => {
    const pair = commentFixture(id, rev);
    for (const c of Object.values(pair)) {
      c.repoId = scope.repoId;
      c.createdAt = common.acceptedAt;
    }
    return pair;
  };
  const deps = {
    privateKey,
    agreement,
    now,
    collectionAt: now() - 1000,
    effectiveAt: now() - 1100,
    readComment,
    resolve: async () => structuredClone(snapshot),
  };
  const read = () =>
    readCoverage(scope, {
      publicKey,
      agreement,
      now,
      effectiveAt: deps.effectiveAt,
      readComment,
      request: (q) => issueCoverage(q, deps),
    });
  return { read, person, grant, snapshot, deps };
}
test("authenticate a scoped employer grant or explicit individual ownership", async () => {
  const { read, person, snapshot } = fixture();
  const [receipt] = await read();
  assert.equal(receipt.grant.verified, true);
  assert.equal(receipt.expiresAt, now() + 25000);
  delete person.grant;
  snapshot.people[0].organizationId = person.organizationId = null;
  assert.equal((await read())[0].organizationId, null);
});
for (const [name, alter] of Object.entries({
  expiredBatch: (f) => (f.snapshot.validUntil = now()),
  longBatch: (f) => (f.snapshot.validUntil = now() + 60001),
  previouslyClosed: (f) => delete f.person.pendingAtAcceptance,
  earlierSubmission: (f) => (f.person.acceptancePR = 9),
  missing: (f) => delete f.person.grant,
  unknown: (f) => delete f.snapshot.people[0].organizationId,
  unverified: (f) => (f.grant.authorityVerified = false),
  expired: (f) => (f.grant.expiresAt = now()),
  withdrawn: (f) => (f.person.revoked = true),
  dispute: (f) => (f.grant.disputed = true),
  stale: (f) => (f.grant.headSha = "c".repeat(40)),
  scope: (f) => f.grant.organizationId++,
  early: (f) => (f.deps.collectionAt = now()),
  duplicate: (f) => f.snapshot.decisions.push(f.person),
  uncovered: (f) => f.snapshot.people.push({ id: 43, organizationId: null }),
  closed: (f) => (f.snapshot.open = false),
  drift: (f) => {
    let n = 0;
    f.deps.resolve = async () => ({ ...f.snapshot, complete: ++n === 1 });
  },
}))
  test("issuer refuses " + name, async () => {
    const f = fixture();
    alter(f);
    await assert.rejects(f.read(), /CLA coverage unavailable/);
  });

function joined() {
  const f = fixture();
  const pr = participationFixture(new Date(f.snapshot.createdAt).toISOString());
  Object.assign(pr, {
    baseRefOid: scope.baseSha,
    headRepository: { databaseId: scope.sourceRepoId },
    isDraft: false,
  });
  for (const id of [40, 41]) {
    f.snapshot.people.push({ id, organizationId: null });
    const row = { ...f.person, id, commentId: 100 + id, organizationId: null };
    delete row.grant;
    f.snapshot.decisions.push(row);
  }
  const sources = {
    now,
    call: async (path, method, { query, variables }) => {
      assert.equal(path, "/graphql");
      assert.equal(method, "POST");
      assert.deepEqual(variables, { number: 8 });
      for (const field of [
        "baseRefOid",
        "headRepository",
        "isDraft",
        "authors(first:100)",
      ])
        assert.ok(query.includes(field));
      return {
        data: { repository: { databaseId: scope.repoId, pullRequest: pr } },
      };
    },
    readDecisions: async () => structuredClone(f.snapshot),
  };
  f.deps.resolve = coverageResolver(sources);
  return { ...f, pr, sources };
}

test("join all GitHub contributors with independent ownership and grant records", async () => {
  const f = joined();
  const rows = await f.read();
  assert.deepEqual(rows.map((r) => r.id).sort(), [40, 41, 42]);
  assert.equal(rows.find((r) => r.id === 42).grant.verified, true);
});
for (const [label, change] of Object.entries({
  missingCoauthor: (f) => {
    f.snapshot.people.shift();
    f.snapshot.decisions.shift();
  },
  missingSubmitter: (f) => {
    f.snapshot.people.splice(1, 1);
    f.snapshot.decisions.splice(1, 1);
  },
  missingAuthor: (f) => {
    f.snapshot.people.pop();
    f.snapshot.decisions.pop();
  },
  staleBase: (f) => (f.pr.baseRefOid = "c".repeat(40)),
  source: (f) => f.pr.headRepository.databaseId++,
  draft: (f) => (f.pr.isDraft = true),
  incomplete: (f) => (f.pr.commits.pageInfo.hasNextPage = true),
  unresolved: (f) =>
    (f.pr.commits.nodes[0].commit.authors.nodes[1].user = null),
  signer: (f) => (f.pr.commits.nodes[0].commit.signature.isValid = false),
  reviewerConflict: (f) => {
    f.pr.author.databaseId = 152498;
    f.snapshot.people.find((p) => p.id === 40).id = 152498;
    f.snapshot.decisions.find((p) => p.id === 40).id = 152498;
  },
  lateSubmission: (f) => (f.pr.createdAt = new Date(now()).toISOString()),
  outage: (f) =>
    (f.sources.readDecisions = async () => {
      throw Error("private evidence");
    }),
  changedDuringRead: (f) => {
    const read = f.sources.readDecisions;
    f.sources.readDecisions = async () => {
      f.pr.state = "CLOSED";
      return read();
    };
  },
}))
  test("participant resolver blocks " + label, async () => {
    const f = joined();
    change(f);
    await assert.rejects(f.read(), /CLA coverage unavailable/);
  });

test("a submission from before collection cannot receive a grant", async () => {
  const f = fixture();
  f.snapshot.createdAt = f.deps.collectionAt - 1;
  await assert.rejects(f.read());
});
