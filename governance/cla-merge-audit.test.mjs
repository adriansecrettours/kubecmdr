import test from "node:test";
import assert from "node:assert/strict";
import { decisionDigest } from "./cla-order.mjs";
import {
  authorityPreview,
  auditMerge,
  reconcileMerge,
} from "./cla-merge-audit.mjs";
const ids = {
  policy: 10,
  release: 20,
  merger: 30,
  bot: 40,
  main: 50,
  authority: 60,
};
const before = "a".repeat(40),
  after = "b".repeat(40);
function fixture() {
  const plan = authorityPreview(ids);
  const source = { source_type: "Repository", source: "dadasco/kubecmdr" };
  const main = { ...source, ...plan.main, id: ids.main },
    authority = { ...source, ...plan.authority, id: ids.authority };
  const suite = {
    id: 70,
    ref: "refs/heads/main",
    repository_id: 1493706001,
    actor_id: ids.bot,
    before_sha: before,
    after_sha: after,
    result: "bypass",
    rule_evaluations: [main, authority].flatMap((group) =>
      group.rules.map((rule) => ({
        rule_type: rule.type,
        rule_source: { type: "ruleset", id: group.id, name: group.name },
        enforcement: "active",
        result: group === authority ? "fail" : "pass",
      })),
    ),
  };
  return { main, authority, suite };
}
const check = (data, config = ids) =>
  auditMerge(config, { before, after }, data);
test("diagnose only a PR-only exception for the update restriction", () => {
  const data = fixture();
  data.suite.rule_evaluations.reverse();
  assert.doesNotThrow(() => check(data));
});
for (const [name, mutate] of Object.entries({
  wrongOwner: (d) => (d.authority.source = "other/kubecmdr"),
  inherited: (d) => (d.main.source_type = "Organization"),
  missing: (d) => d.suite.rule_evaluations.pop(),
  duplicate: (d) => (d.suite.rule_evaluations[1] = d.suite.rule_evaluations[0]),
  changedActor: (d) => (d.suite.actor_id = ids.merger),
  oldTip: (d) => (d.suite.before_sha = after),
  otherTarget: (d) => (d.suite.ref = "refs/heads/other"),
  wrongRepo: (d) => d.suite.repository_id++,
  deleted: (d) => (d.suite.rule_evaluations[0].enforcement = "deleted ruleset"),
  unbound: (d) => delete d.suite.rule_evaluations[0].rule_source.id,
  failedCheck: (d) =>
    (d.suite.rule_evaluations.find(
      (x) => x.rule_type === "required_status_checks",
    ).result = "fail"),
  wrongSource: (d) =>
    (d.suite.rule_evaluations.at(-1).rule_source.id = ids.main),
  staleStatus: (d) => (d.suite.result = "fail"),
  direct: (d) => (d.authority.bypass_actors[0].bypass_mode = "always"),
  secondActor: (d) =>
    d.authority.bypass_actors.push({ actor_type: "OrganizationAdmin" }),
  wrongApp: (d) => (d.authority.bypass_actors[0].actor_id = ids.release),
  excluded: (d) =>
    d.authority.conditions.ref_name.exclude.push("refs/heads/main"),
  weakened: (d) => d.main.rules.at(-1).parameters.required_status_checks.pop(),
  admin: (d) => d.main.bypass_actors.push({ actor_type: "OrganizationAdmin" }),
  missingRule: (d) => d.main.rules.pop(),
}))
  test("reject " + name, () => {
    const data = fixture();
    mutate(data);
    assert.throws(() => check(data));
  });
test("reject reused App and ruleset IDs and invalid commit bindings", () => {
  for (const bad of [
    { merger: ids.policy },
    { merger: ids.release },
    { merger: 15368 },
    { bot: ids.merger },
    { authority: ids.main },
    { policy: null },
  ]) {
    assert.throws(() => authorityPreview({ ...ids, ...bad }));
  }
  for (const sha of [before, "0".repeat(40), "not a SHA"])
    assert.throws(() => auditMerge(ids, { before, after: sha }, fixture()));
});

function lostReply() {
  const scope = {
    repoId: 1493706001,
    sourceRepoId: 42,
    prNumber: 17,
    headSha: "c".repeat(40),
    baseSha: before,
  };
  const attempt = {
    scope,
    agreement: "d".repeat(64),
    tip: "e".repeat(40),
    binding: "f".repeat(64),
  };
  const record = {
    binding: attempt.binding,
    decision: decisionDigest(attempt),
    status: "consumed",
  };
  const pr = {
    number: 17,
    state: "closed",
    merged: true,
    merged_by: { id: ids.bot, type: "Bot" },
    merge_commit_sha: after,
    base: { ref: "main", repo: { id: scope.repoId } },
    head: { repo: { id: 42 }, sha: scope.headSha },
  };
  const tree = { sha: "1".repeat(40) };
  const head = { sha: scope.headSha, commit: { tree } };
  const commit = {
    sha: after,
    parents: [{ sha: before }, { sha: scope.headSha }],
    commit: { tree: { ...tree }, verification: { verified: true } },
  };
  return { attempt, record, pr, head, commit, branch: after, rules: fixture() };
}
test("a lost response can be reconciled without reopening a consumed or suspended decision", () => {
  const data = lostReply();
  assert.equal(reconcileMerge(ids, structuredClone(data)), "merged");
  data.record.status = "suspended";
  assert.equal(reconcileMerge(ids, data), "merged-review-required");
  assert.equal(data.record.status, "suspended");
});
for (const [name, mutate] of Object.entries({
  withdrawal: (d) => {
    d.record.status = "suspended";
    d.record.decision = null;
  },
  stale: (d) => (d.record.binding = "1".repeat(64)),
  substituted: (d) => (d.record.decision = "1".repeat(64)),
  agreement: (d) => (d.attempt.agreement = "2".repeat(64)),
  tip: (d) => (d.attempt.tip = "3".repeat(40)),
  fork: (d) => d.pr.head.repo.id++,
  pr: (d) => d.pr.number++,
  base: (d) => (d.pr.base.ref = "elsewhere"),
  reopened: (d) => (d.pr.state = "open"),
  unmerged: (d) => (d.pr.merged = false),
  actor: (d) => d.pr.merged_by.id++,
  unsigned: (d) => (d.commit.commit.verification.verified = false),
  parents: (d) => d.commit.parents.reverse(),
  tree: (d) => (d.commit.commit.tree.sha = "2".repeat(40)),
  head: (d) => (d.head.sha = before),
  moved: (d) => (d.branch = before),
  suite: (d) => (d.rules.suite.before_sha = after),
  missing: (d) => delete d.rules.authority,
  bypass: (d) =>
    d.rules.main.bypass_actors.push({ actor_type: "OrganizationAdmin" }),
}))
  test("hold uncertain merge / " + name, () => {
    const d = lostReply();
    mutate(d);
    assert.equal(reconcileMerge(ids, d), "hold");
  });

test("missing reconciliation evidence always holds", () => {
  for (const data of [null, undefined, {}, false])
    assert.equal(reconcileMerge(ids, data), "hold");
});
test("recovery recomputes the original v1 bytes independent of input key order", () => {
  const d = lostReply();
  d.attempt.scope = Object.fromEntries(
    Object.entries(d.attempt.scope).reverse(),
  );
  assert.equal(
    decisionDigest(d.attempt),
    "27192391256e2ecea2c0091f7a4c05fc8c4fd2fbb99dc4ae2209887a6f538519",
  );
});
