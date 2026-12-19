import assert from "node:assert/strict";
import test from "node:test";
import { desiredRules, drift } from "./rules.mjs";

const expected = desiredRules(10, 20);
const params = (branch, type) =>
  branch.rules.find((rule) => rule.type === type).parameters;
const status = (branch) => params(branch, "required_status_checks");

test("readback tolerates generated metadata and rule ordering", () => {
  const actual = structuredClone(expected);
  assert.equal(
    params(actual.main, "pull_request").required_approving_review_count,
    0,
  );
  assert.deepEqual(actual.main.bypass_actors, []);
  actual.main.id = 42;
  actual.main.rules.reverse();
  assert.deepEqual(drift(expected, actual), []);
  assert.deepEqual(status(actual.main).required_status_checks, [
    { context: "kubecmdr-policy", integration_id: 10 },
    { context: "laptop/docs-release", integration_id: 10 },
    { context: "laptop/unit-tests", integration_id: 10 },
    { context: "laptop/dependencies", integration_id: 10 },
    { context: "parity-macos", integration_id: 15368 },
    { context: "parity-windows", integration_id: 15368 },
  ]);
  assert.deepEqual(actual.creation.bypass_actors, [
    { actor_type: "Integration", actor_id: 20, bypass_mode: "always" },
  ]);
  assert.deepEqual(actual.immutable.bypass_actors, []);
  assert.deepEqual(
    actual.immutable.rules.map((r) => r.type),
    ["update", "deletion"],
  );
});

for (const [name, change] of Object.entries({
  admin: ({ main }) =>
    main.bypass_actors.push({ actor_type: "OrganizationAdmin" }),
  issuer: ({ main }) =>
    (status(main).required_status_checks[0].integration_id = 99),
  unrestricted: ({ creation }) => (creation.rules = []),
  approvals: ({ main }) =>
    (params(main, "pull_request").required_approving_review_count = 1),
  extraRule: ({ main }) => main.rules.push({ type: "unexpected" }),
  signatures: ({ main }) =>
    (main.rules = main.rules.filter((r) => r.type !== "required_signatures")),
  stale: ({ main }) =>
    (status(main).strict_required_status_checks_policy = false),
  disabled: ({ immutable }) => (immutable.enforcement = "disabled"),
  excluded: ({ immutable }) =>
    immutable.conditions.ref_name.exclude.push("refs/tags/v1"),
  unreadable: (actual) => delete actual.main.bypass_actors,
  cleanup: ({ repository }) => (repository.delete_branch_on_merge = false),
  missing: (actual) => delete actual.creation,
}))
  test("drift detects " + name, () => {
    const actual = structuredClone(expected);
    change(actual);
    assert.ok(drift(expected, actual).length);
  });

test("reject wildcard, invalid and shared App IDs", () => {
  for (const id of [-1, 0, 1.1, null, "10", 20])
    assert.throws(() => desiredRules(id, 20));
  assert.throws(() => desiredRules(10, -1));
});

test("protect exactly main and both release tag rulesets", () => {
  for (const [rule, target, ref] of [
    [expected.main, "branch", "refs/heads/main"],
    [expected.creation, "tag", "refs/tags/v*"],
    [expected.immutable, "tag", "refs/tags/v*"],
  ]) {
    assert.equal(rule.target, target);
    assert.deepEqual(rule.conditions.ref_name, { include: [ref], exclude: [] });
  }
});
