import { controller, names } from "./laptop.mjs";
import { isDeepStrictEqual } from "node:util";
import { suspendAuthorizations } from "./cla-order.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { commentFixture, externalApproved } from "./fixtures.mjs";
import {
  rehearseIntegration,
  integrationCoverage,
  integrationProvenance,
} from "./cla-integration.mjs";

function example() {
  const baseSha = "a".repeat(40),
    headSha = "b".repeat(40),
    tree = "d".repeat(40);
  const source = {
    repoId: 1493706001,
    sourceRepoId: 10,
    prNumber: 1,
    baseSha,
    headSha,
  };
  const target = {
    ...source,
    sourceRepoId: source.repoId,
    prNumber: 2,
    headSha: "c".repeat(40),
  };
  return {
    source,
    target,
    main: baseSha,
    sourceTree: tree,
    sourceAuthor: 41,
    targetAuthor: 152498,
    targetBranch: "cla-integration/1",
    sourceOpen: true,
    targetOpen: true,
    contributors: new Set([41, 42]),
    approval: {
      ...source,
      state: "APPROVED",
      reviewerId: 152498,
      dismissed: false,
      expiresAt: 300,
    },
    sourceComparison: { status: "ahead", mergeBase: baseSha },
    request: {
      sha: target.headSha,
      tree,
      parents: ["e".repeat(40)],
      signerId: 152498,
      verified: true,
      authorId: 152498,
      committerId: 152498,
      message:
        "Request review\n\nReview-Impact: internal\nReview-Docs: Guide updated\nReview-OpenAI: native\nReview-Request: 2",
    },
    wrapper: {
      sha: "e".repeat(40),
      tree,
      parents: [baseSha, headSha],
      signerId: 152498,
      verified: true,
      message: "Integrate external PR #1 from repository 10 at " + headSha,
      authorId: 152498,
      committerId: 152498,
    },
  };
}
test("bind separate source and integration revisions without losing participants", () => {
  const data = example();
  assert.deepEqual(integrationProvenance(data, 200), {
    source: data.source,
    target: data.target,
    contributors: [41, 42],
  });
});
test("reject changed trees, lost ancestry, ambiguous authorship and stale approvals", () => {
  for (const change of [
    (d) => d.request.parents.push(d.main),
    (d) => (d.request.parents[0] = d.source.headSha),
    (d) => (d.request.sha = d.main),
    (d) => (d.request.tree = d.main),
    (d) => (d.request.verified = false),
    (d) => (d.request.signerId = 42),
    (d) => (d.request.message += "\nReview-Request: 1"),
    (d) => (d.request.message += "\nCo-authored-by: other"),
    (d) => (d.request.message = d.request.message.replace("native", "allow")),
    (d) =>
      (d.request.message = d.request.message.replace(
        "Request: 2",
        "Request: 1",
      )),
    (d) => (d.sourceAuthor = 99),
    (d) => (d.targetAuthor = 41),
    (d) => d.contributors.delete(41),
    (d) => (d.wrapper.tree = d.main),
    (d) => d.wrapper.parents.reverse(),
    (d) => d.wrapper.parents.pop(),
    (d) => d.wrapper.parents.push(d.main),
    (d) => (d.wrapper.sha = d.main),
    (d) => (d.wrapper.verified = false),
    (d) => (d.wrapper.signerId = 42),
    (d) => (d.wrapper.authorId = 42),
    (d) => (d.wrapper.committerId = 42),
    (d) => (d.wrapper.message += "\nReview-OpenAI: native"),
    (d) => (d.source.prNumber = 3),
    (d) => (d.target.prNumber = d.source.prNumber),
    (d) => (d.source.sourceRepoId = d.target.repoId),
    (d) => (d.target.sourceRepoId = 10),
    (d) => (d.main = d.source.headSha),
    (d) => (d.target.baseSha = d.target.headSha),
    (d) => (d.sourceComparison.status = "diverged"),
    (d) => (d.sourceComparison.mergeBase = d.source.headSha),
    (d) => d.contributors.add(152498),
    (d) => d.contributors.clear(),
    (d) => d.contributors.add(null),
    (d) => (d.approval.headSha = d.target.headSha),
    (d) => (d.approval.reviewerId = 42),
    (d) => (d.approval.dismissed = true),
    (d) => (d.approval.expiresAt = 200),
    (d) => (d.approval.state = "COMMENTED"),
    (d) => (d.sourceOpen = false),
    (d) => (d.targetOpen = false),
  ]) {
    const data = example();
    change(data);
    assert.throws(() => integrationProvenance(data, 200), String(change));
  }
});

function rehearsal() {
  const data = example();
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const clock = externalApproved.now;
  data.approval.expiresAt = clock + 30000;
  data.owners = new Map([
    [41, null],
    [42, null],
  ]);
  const io = {
    read: async () => structuredClone(data),
    provider: {
      publicKey,
      agreement: externalApproved.cla.revision,
      effectiveAt: clock - 2000,
      now: () => clock,
      readComment(id, revision) {
        const evidence = commentFixture(id, revision);
        for (const row of Object.values(evidence))
          row.repoId = data.source.repoId;
        return evidence;
      },
      async request({ nonce, domain }) {
        const receipts = [41, 42].map((id) => {
          const row = {
            ...externalApproved.cla.receipts[0],
            ...data.source,
            id,
            commentId: 100 + id,
            acceptancePR: 8,
          };
          delete row.verified;
          return row;
        });
        io.change(receipts);
        const payload = JSON.stringify({
          nonce,
          domain,
          issuedAt: clock,
          receipts,
        });
        return {
          payload,
          signature: sign(null, Buffer.from(payload), privateKey),
        };
      },
    },
    change: () => {},
  };
  return { data, io };
}
test("challenge the source twice and bind coverage to one integration", async () => {
  const { data, io } = rehearsal();
  let count = 0;
  io.change = () => {
    count++;
  };
  const result = await integrationCoverage(io);
  assert.equal(count, 2);
  assert.deepEqual(result, {
    source: data.source,
    target: data.target,
    contributors: [41, 42],
  });
});
test("block withdrawal, missing participants, ownership changes and movement during the check", async () => {
  for (const change of [
    (data, rows) => rows.pop(),
    (data, rows) => (rows[0].expiresAt -= 1),
    (data, rows) => (rows[0].revoked = true),
    (data, rows) => (rows[0].headSha = data.target.headSha),
    (data) => (data.targetOpen = false),
    (data) => (data.approval.dismissed = true),
    (data) => data.owners.set(42, 123),
    (data) => data.owners.delete(41),
    (data) => (data.sourceAuthor = 42),
    (data) => (data.main = data.source.headSha),
  ]) {
    const { data, io } = rehearsal();
    let n = 0;
    io.change = (rows) => {
      if (++n === 2) change(data, rows);
    };
    await assert.rejects(
      integrationCoverage(io),
      /Integration coverage unavailable/,
    );
    assert.equal(n, 2);
  }
});

function ordering() {
  const { io, data } = rehearsal();
  const binding = "e".repeat(64);
  const tip = "f".repeat(40);
  const checks = [
    "kubecmdr-policy",
    "laptop/docs-release",
    "laptop/unit-tests",
    "laptop/dependencies",
    "parity-macos",
    "parity-windows",
  ].map((name, i) => ({
    ...data.target,
    name,
    issuer: i < 4 ? 6214250 : 15368,
    verified: true,
    conclusion: "success",
    id: i + 1,
  }));
  const evidence = {
    guest: names.map((name) => ({
      ...data.target,
      name,
      controller,
      external: true,
      verified: true,
      conclusion: "success",
      runId: 4,
      jobId: 5,
    })),
    binding,
    tip,
    checks,
    expiresAt: externalApproved.now + 10000,
  };
  let row = { binding, status: "open", decision: null };
  const store = {
    read: async () => structuredClone(row),
    async replace(old, next) {
      if (!isDeepStrictEqual(row, old)) return false;
      row = structuredClone(next);
      return true;
    },
  };
  return {
    io: { ...io, store, control: async () => structuredClone(evidence) },
    evidence,
    data,
  };
}
test("consumption binds both PRs and suspension preserves the one decision", async () => {
  const { io } = ordering();
  await rehearseIntegration(io);
  const row = await io.store.read();
  assert.equal(row.status, "consumed");
  await suspendAuthorizations(io.store);
  assert.deepEqual(await io.store.read(), { ...row, status: "suspended" });
  await assert.rejects(rehearseIntegration(io));
});
test("withdrawal wins before conditional consumption even after a clean check", async () => {
  const { io } = ordering();
  const replace = io.store.replace;
  io.store.replace = async (old, next) => {
    if (next.status === "consumed") await suspendAuthorizations(io.store);
    return replace(old, next);
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).decision, null);
});
test("uncertain consumption never replays", async () => {
  const { io } = ordering();
  const replace = io.store.replace;
  io.store.replace = async (...args) => {
    await replace(...args);
    throw Error();
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).status, "consumed");
  await assert.rejects(rehearseIntegration(io));
});
test("reject missing or stale checks, changed PR evidence, expired or changed windows", async () => {
  for (const change of [
    (e) => e.checks.pop(),
    (e) => (e.checks[1].issuer = 15368),
    (e) => (e.checks[1].name = e.checks[0].name),
    (e) => (e.checks[5].verified = false),
    (e) => (e.checks[0].conclusion = "skipped"),
    (e, d) => (e.checks[0].headSha = d.source.headSha),
    (e) => (e.expiresAt = externalApproved.now),
    (e) => (e.tip = "1".repeat(40)),
    (e) => (e.binding = "1".repeat(64)),
    (e, d) => d.target.prNumber++,
    (e, d) => (d.approval.dismissed = true),
  ]) {
    const { io, evidence, data } = ordering();
    let n = 0;
    const original = io.read;
    io.read = async () => {
      if (++n === 2) change(evidence, data);
      return original();
    };
    await assert.rejects(rehearseIntegration(io));
    assert.equal((await io.store.read()).status, "open");
  }
});
test("an edit while reading final controls blocks authorization", async () => {
  const { io, data } = ordering();
  const control = io.control;
  let reads = 0;
  io.control = async () => {
    if (++reads === 2) data.sourceOpen = false;
    return control();
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).status, "open");
});
test("movement during the write leaves the slot consumed and prevents a handoff", async () => {
  const { io, data } = ordering();
  const replace = io.store.replace;
  io.store.replace = async (...args) => {
    data.targetOpen = false;
    return replace(...args);
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).status, "consumed");
});
test("an integration requires matching guest evidence even with all six checks green", async () => {
  for (const change of [
    (d, e) => (d.targetBranch = "main"),
    (d, e) => (d.targetBranch = "cla-integration/23"),
    (d, e) => delete e.guest,
    (d, e) => e.guest.pop(),
    (d, e) => (e.guest[0].external = false),
    (d, e) => (e.guest[0].controller = "0".repeat(64)),
    (d, e) => e.guest[1].runId++,
    (d, e) => e.guest[2].jobId++,
    (d, e) => (e.guest[1].headSha = d.source.headSha),
    (d, e) => (e.guest[0].name = e.guest[2].name),
    (d, e) => (e.guest[2].conclusion = "skipped"),
  ]) {
    const { data, evidence, io } = ordering();
    change(data, evidence);
    await assert.rejects(rehearseIntegration(io));
    assert.equal((await io.store.read()).status, "open");
  }
});
