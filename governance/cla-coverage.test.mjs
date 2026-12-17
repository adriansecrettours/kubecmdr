import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readCoverage } from "./cla-coverage.mjs";
import { externalApproved, commentFixture } from "./fixtures.mjs";
import { decide } from "./decision.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
function service(change = () => {}) {
  return {
    publicKey,
    effectiveAt: externalApproved.now - 2000,
    readComment: commentFixture,
    agreement: externalApproved.cla.revision,
    now: () => externalApproved.now,
    async request({ domain, nonce }) {
      const receipt = structuredClone(externalApproved.cla.receipts[0]);
      delete receipt.verified;
      const response = {
        domain,
        nonce,
        issuedAt: externalApproved.now,
        receipts: [receipt],
      };
      change(receipt, response);
      for (const row of response.receipts) {
        row.commentId ??= 100 + row.id;
        row.acceptancePR ??= 8;
      }
      const payload = JSON.stringify(response);
      return {
        payload,
        signature: sign(null, Buffer.from(payload), privateKey),
      };
    },
  };
}

function company(r) {
  r.organizationId = 51;
  r.grant = { ...r, representativeId: 52, authorityVerified: true };
}

test("authenticated individual and company records still require independent coverage and review", async () => {
  const s = structuredClone(externalApproved);
  s.externalCoauthors.push(43);
  s.identities[2].organizationId = 51;
  const provider = service((r, response) => {
    const second = { ...r, id: 43 };
    company(second);
    response.receipts.push(second);
  });
  s.cla.receipts = await readCoverage(s, provider);
  assert.deepEqual(decide(s), []);
  s.identities[2].organizationId = 99;
  assert.ok(decide(s).length);
  s.identities[2].organizationId = 51;
  s.reviews = [];
  assert.ok(decide(s).length);
});

const blocked = (provider) =>
  assert.rejects(readCoverage(externalApproved, provider), {
    message: "CLA coverage unavailable",
  });
test("reject replay, wrong signer, altered bytes and provider outage without leaking errors", async () => {
  const provider = service();
  const first = provider.request;
  let previous;
  provider.request = async (challenge) => (previous ??= await first(challenge));
  await readCoverage(externalApproved, provider);
  await blocked(provider);
  await blocked({
    ...service(),
    publicKey: generateKeyPairSync("ed25519").publicKey,
  });
  await blocked({
    ...service(),
    request: async (challenge) => {
      const packet = await first(challenge);
      packet.payload += " ";
      return packet;
    },
  });
  await blocked({
    ...service(),
    request: async () => {
      throw Error("private provider details");
    },
  });
});

for (const [name, change] of Object.entries({
  domain: (_, packet) => (packet.domain = "other"),
  nonce: (_, packet) => (packet.nonce = "stale"),
  duplicate: (r, packet) => packet.receipts.push(r),
  empty: (_, packet) => (packet.receipts = []),
  future: (_, packet) => packet.issuedAt++,
  untrustedFlag: (r) => (r.verified = true),
  swappedComment: (r) => (r.commentId = 143),
  wrongAcceptancePR: (r) => (r.acceptancePR = 9),
  oldAgreement: (r) => (r.revision = "f".repeat(64)),
  wrongFork: (r) => r.sourceRepoId++,
  wrongPR: (r) => r.prNumber++,
  wrongBase: (r) => (r.baseSha = "c".repeat(40)),
  wrongHead: (r) => (r.headSha = "d".repeat(40)),
  unknownOwner: (r) => delete r.organizationId,
  revoked: (r) => (r.revoked = true),
  disputed: (r) => (r.disputed = true),
  longLifetime: (r) => r.expiresAt++,
  expired: (r) => (r.expiresAt = externalApproved.now),
  absentGrant: (r) => (r.organizationId = 51),
  mismatchedGrant: (r) => {
    company(r);
    r.grant.id++;
  },
  grantBeforeEffectiveDate: (r) => {
    company(r);
    r.grant.acceptedAt = externalApproved.now - 2001;
  },
  expiredGrant: (r) => {
    company(r);
    r.grant.expiresAt = externalApproved.now;
  },
  unverifiedAuthority: (r) => {
    company(r);
    r.grant.authorityVerified = false;
  },
}))
  test("reject signed CLA response with " + name, () =>
    blocked(service(change)),
  );

for (const [name, alter] of Object.entries({
  deletion: (pair) => delete pair.current,
  edited: (pair) => (pair.current.lastEditedAt = pair.current.createdAt),
  missingHistory: (pair) => delete pair.current.lastEditedAt,
  copiedText: (pair) => (pair.original.body = "unrelated"),
  wrongSender: (pair) => pair.original.senderId++,
  wrongAction: (pair) => (pair.original.action = "edited"),
  app: (pair) => (pair.current.viaApp = true),
  bot: (pair) => (pair.current.authorType = "Bot"),
  differentAccount: (pair) => pair.current.authorId++,
  differentComment: (pair) => pair.current.commentId++,
  differentTime: (pair) => pair.current.createdAt++,
  issue: (pair) => (pair.original.isPullRequest = false),
  moved: (pair) => pair.current.prNumber++,
  fork: (pair) => pair.original.repoId++,
  quoted: (pair) => (pair.current.body = "> " + pair.current.body),
  differentTerms: (pair) =>
    (pair.current.body = pair.current.body.replace(
      "e".repeat(64),
      "f".repeat(64),
    )),
}))
  test("reject GitHub evidence with " + name, () =>
    blocked({
      ...service(),
      readComment(...args) {
        const pair = commentFixture(...args);
        alter(pair);
        return pair;
      },
    }),
  );

test("reject pre-adoption comments and expiry during GitHub lookup", async () => {
  await blocked({ ...service(), effectiveAt: externalApproved.now });
  let time = externalApproved.now;
  await blocked({
    ...service(),
    now: () => time,
    readComment(...args) {
      time += 60_000;
      return commentFixture(...args);
    },
  });
});
