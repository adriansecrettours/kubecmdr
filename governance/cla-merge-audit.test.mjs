import test from "node:test";
import assert from "node:assert/strict";
import { authorityPreview, auditMerge } from "./cla-merge-audit.mjs";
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
