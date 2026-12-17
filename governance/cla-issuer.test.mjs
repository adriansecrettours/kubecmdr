import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readCoverage } from "./cla-coverage.mjs";
import { issueCoverage } from "./cla-issuer.mjs";
import { commentFixture } from "./fixtures.mjs";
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
    collectionAt: now() - 900,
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
