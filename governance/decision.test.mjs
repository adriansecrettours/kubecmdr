import test from "node:test";
import assert from "node:assert/strict";
import { solo, externalApproved } from "./fixtures.mjs";
import { decide } from "./decision.mjs";

test("solo passes with legal acceptance disabled", () =>
  assert.deepEqual(decide(solo), []));
test("approved external passes", () =>
  assert.deepEqual(decide(externalApproved), []));
test("ignores inherited base commits", () =>
  assert.deepEqual(
    decide({
      ...solo,
      commits: [{ sha: solo.baseSha, inherited: true }, ...solo.commits],
    }),
    [],
  ));
function deny(name, fixture, mutate) {
  test(name, () => {
    const s = structuredClone(fixture);
    mutate(s);
    assert.ok(decide(s).length);
  });
}
for (const [name, mutate] of Object.entries({
  incomplete: (s) => delete s.complete,
  unknownIdentity: (s) => (s.identities[0].verified = false),
  missingCommit: (s) => (s.commits = []),
  unverified: (s) =>
    s.commits.unshift({
      ...s.commits[0],
      sha: "c".repeat(40),
      verified: false,
    }),
  staleBranch: (s) => (s.current = false),
  reused: (s) => (s.merged = [[1, s.name]]),
  ambiguous: (s) => (s.competing = [externalApproved]),
  coauthor: (s) => (s.externalCoauthors = [42]),
  mixed: (s) => (s.commits[0].coauthors = [42]),
  unknownBot: (s) => (s.identities[0].type = "bot"),
  objection: (s) => (s.objections = ["changes requested"]),
  expired: (s) => (s.automated.expiresAt = s.now),
  forged: (s) => (s.automated.verified = false),
  wrongPR: (s) => s.automated.prNumber++,
  missingImpact: (s) => (s.impact.documentation = " "),
  visibleWithoutNotes: (s) => (s.impact.visible = true),
  lockMismatch: (s) => (s.release.head.lock = "0.1.0"),
  failed: (s) => (s.checks[0].conclusion = "failure"),
  skipped: (s) => (s.checks[1].conclusion = "skipped"),
  oldBase: (s) => (s.checks[2].baseSha = "c".repeat(40)),
  unitTestsRequired: (s) =>
    (s.checks = s.checks.filter((c) => c.name !== "unit-tests")),
  dependenciesRequired: (s) =>
    (s.checks = s.checks.filter((c) => c.name !== "dependencies")),
  duplicate: (s) => s.checks.push(s.checks[0]),
  wrongSource: (s) => s.checks[1].sourceRepoId++,
}))
  deny(name, solo, mutate);
for (const [name, mutate] of Object.entries({
  disabled: (s) => (s.cla.enabled = false),
  missing: (s) => (s.cla.receipts = []),
  revoked: (s) => (s.cla.receipts[0].revoked = true),
  staleAgreement: (s) => (s.cla.revision = "fixture-v2"),
  unauthorized: (s) => (s.cla.receipts[0].authorized = false),
  secondContributor: (s) => s.commits[0].coauthors.push(43),
  dismissed: (s) => (s.reviews[0].dismissed = true),
  stale: (s) => (s.reviews[0].headSha = s.baseSha),
  unapproved: (s) => (s.reviews = []),
  selfApproval: (s) => (s.authorId = 10),
  reviewingOwnCommit: (s) => (s.commits[0].authorId = 10),
  botWithoutPolicy: (s) => (s.identities[1].type = "bot"),
}))
  deny(name, externalApproved, mutate);
test("approved verified bot needs independent review but no human receipt", () => {
  const s = structuredClone(externalApproved);
  s.identities[1].type = "bot";
  s.approvedBots = [42];
  s.cla.receipts = [];
  assert.deepEqual(decide(s), []);
});
test("malformed snapshots fail closed", () => {
  for (const s of [
    null,
    {},
    { ...solo, checks: null },
    { ...solo, identities: [null] },
  ])
    assert.ok(decide(s).length);
});
deny("unresolved review on solo PR", solo, (s) =>
  s.reviews.push({
    reviewerId: 42,
    state: "CHANGES_REQUESTED",
    dismissed: false,
  }),
);
deny(
  "expired maintainer approval",
  externalApproved,
  (s) => (s.reviews[0].expiresAt = s.now),
);
deny("duplicate revoked receipt", externalApproved, (s) =>
  s.cla.receipts.push({ ...s.cla.receipts[0], revoked: true }),
);
test("all external contributors covered", () => {
  const s = structuredClone(externalApproved);
  s.commits[0].coauthors.push(43);
  s.cla.receipts.push({ ...s.cla.receipts[0], id: 43 });
  assert.deepEqual(decide(s), []);
});
for (const [name, review] of Object.entries({
  missingState: { reviewerId: 42, dismissed: false },
  unknownState: { reviewerId: 42, dismissed: true, state: "UNKNOWN" },
  missingReviewer: { dismissed: false, state: "COMMENTED" },
  missingDismissal: { reviewerId: 42, state: "COMMENTED" },
  inconsistentDismissal: {
    reviewerId: 42,
    state: "DISMISSED",
    dismissed: false,
  },
}))
  deny(name, solo, (s) => s.reviews.push(review));
test("comments and dismissed objections allow solo review", () => {
  assert.deepEqual(
    decide({
      ...solo,
      reviews: [
        { reviewerId: 42, state: "COMMENTED", dismissed: false },
        { reviewerId: 43, state: "CHANGES_REQUESTED", dismissed: true },
      ],
    }),
    [],
  );
});

test("even the original PR cannot substitute absence evidence for the base changelog", () => {
  const s = structuredClone(solo);
  for (const item of [s, s.impact, s.automated, ...s.checks])
    Object.assign(item, {
      repoId: 1493706001,
      sourceRepoId: 1493706001,
      prNumber: 19,
    });
  s.release.base.changelog = "";
  s.release.base.changelogAbsence = {
    verified: true,
    baseSha: s.baseSha,
    path: "CHANGELOG.md",
    source: "git-tree",
  };
  s.release.head.changelog +=
    "\n## [0.2.0] - 2026-12-13\nDesktop downloads.\n## [0.1.0] - 2026-12-12\nFirst release.";
  assert.ok(decide(s).includes("Missing changelog."));
});
for (const side of ["base", "head"])
  deny(
    "missing " + side + " changelog",
    solo,
    (s) => (s.release[side].changelog = ""),
  );
test("historical edits require a verified maintainer reason", () => {
  const s = structuredClone(solo);
  s.release.head.changelog += "\n## [0.2.0] - 2026-12-13\nDesktop downloads.";
  s.release.base.changelog = s.release.head.changelog;
  s.release.head.changelog += " Updated text.";
  assert.ok(decide(s).length);
  s.impact.correction = "Correct platform details";
  assert.deepEqual(decide(s), []);
  s.impact.verified = false;
  assert.ok(decide(s).length);
});

function corporate() {
  const s = structuredClone(externalApproved);
  s.identities[1].organizationId = 51;
  s.cla.receipts[0].organizationId = 51;
  s.cla.receipts[0].grant = {
    ...s.cla.receipts[0],
    representativeId: 52,
    authorityVerified: true,
  };
  return s;
}

test("company work needs both current assent and a matching company grant", () => {
  assert.deepEqual(decide(corporate()), []);
});
for (const [name, mutate] of Object.entries({
  conflictingOwner: (s) => (s.identities[1].organizationId = null),
  missingOwner: (s) => delete s.identities[1].organizationId,
  unknownOwner: (s) => (s.identities[1].organizationId = 0),
  wrongHead: (s) => (s.cla.receipts[0].headSha = s.baseSha),
  wrongBase: (s) => (s.cla.receipts[0].baseSha = s.headSha),
  wrongRepository: (s) => s.cla.receipts[0].repoId++,
  wrongFork: (s) => s.cla.receipts[0].sourceRepoId++,
  wrongPull: (s) => s.cla.receipts[0].prNumber++,
  futureAssent: (s) => (s.cla.receipts[0].acceptedAt = s.now + 1),
  missingAssent: (s) => delete s.cla.receipts[0].acceptedAt,
  expiredCoverage: (s) => (s.cla.receipts[0].expiresAt = s.now),
  disputed: (s) => (s.cla.receipts[0].disputed = true),
  ambiguousRevision: (s) =>
    s.cla.receipts.push({ ...s.cla.receipts[0], revision: "old" }),
  unpinnedText: (s) => (s.cla.revision = s.cla.receipts[0].revision = "latest"),
  missingGrant: (s) => delete s.cla.receipts[0].grant,
  differentCompany: (s) => s.cla.receipts[0].grant.organizationId++,
  differentEmployee: (s) => s.cla.receipts[0].grant.id++,
  noRepresentative: (s) => delete s.cla.receipts[0].grant.representativeId,
  unverifiedAuthority: (s) =>
    (s.cla.receipts[0].grant.authorityVerified = false),
  revokedCompany: (s) => (s.cla.receipts[0].grant.revoked = true),
  staleCompany: (s) => (s.cla.receipts[0].grant.revision = "f".repeat(64)),
  expiredCompany: (s) => (s.cla.receipts[0].grant.expiresAt = s.now),
  wrongCompanyScope: (s) => s.cla.receipts[0].grant.prNumber++,
  uncoveredCoauthor: (s) => {
    s.externalCoauthors.push(43);
    s.identities[2].organizationId = 51;
    s.cla.receipts.push({ ...s.cla.receipts[0], id: 43 });
  },
}))
  test("CLA rejects " + name, () => {
    const s = corporate();
    mutate(s);
    assert.ok(decide(s).some((error) => error.includes("CLA receipt")));
  });

test("CLA failure does not identify a contributor in the public reason", () => {
  const s = structuredClone(externalApproved);
  s.cla.receipts = [];
  assert.deepEqual(decide(s), ["Current authorized CLA receipt required."]);
});
