import test from "node:test";
import assert from "node:assert/strict";
import { desiredRules } from "./rules.mjs";
import { ruleMessage, verifySnapshot } from "./cla-rule-proof.mjs";

const now = 1800000000000;
const target = {
  prNumber: 10,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
function sample() {
  return {
    ...desiredRules(6214250, 6214253).main,
    id: 29527607,
    source: "dadasco/kubecmdr",
    source_type: "Repository",
    updated_at: "2026-12-19T02:09:05.300+01:00",
  };
}
test("signer must see a complete policy and explicit empty bypass list", () => {
  for (const change of [
    (r) => delete r.bypass_actors,
    (r) => r.bypass_actors.push({ actor_id: 1 }),
    (r) => (r.source = "other"),
    (r) => r.id++,
    (r) => (r.enforcement = "disabled"),
    (r) => r.rules.pop(),
    (r) => (r.updated_at = "invalid"),
    (r) =>
      r.rules
        .find((x) => x.type === "required_status_checks")
        .parameters.required_status_checks.pop(),
  ]) {
    const r = sample();
    change(r);
    assert.throws(() => ruleMessage(r, target, now, now));
  }
});
test("read-only proof binds the revisions, rule version, policy and lifetime", async () => {
  const r = sample(),
    expected = ruleMessage(r, target, now, now);
  delete r.bypass_actors;
  r.updated_at = "2026-12-19T01:09:05.300Z";
  const verify = async (message) => {
    assert.equal(message, expected);
    return true;
  };
  const check = (rule = r, t = target, time = now + 1000, verifier = verify) =>
    verifySnapshot(
      async () => rule,
      t,
      now,
      verifier,
      () => time,
    );
  await check();
  for (const variant of [
    { prNumber: 11 },
    { headSha: "d".repeat(40) },
    { baseSha: "e".repeat(40) },
  ])
    await assert.rejects(check(r, { ...target, ...variant }));
  for (const change of [
    { updated_at: "2026-12-19T01:09:05.301Z" },
    { bypass_actors: [{}] },
    { bypass_actors: null },
    { enforcement: "disabled" },
  ])
    await assert.rejects(check({ ...r, ...change }));
  for (const time of [now - 1, now + 900000])
    await assert.rejects(check(r, target, time));
  await assert.rejects(
    check(r, target, now, async () => {
      throw Error("bad signature");
    }),
  );
  let reads = 0;
  await assert.rejects(
    verifySnapshot(
      async () =>
        ++reads === 1 ? r : { ...r, updated_at: "2026-12-19T01:09:06Z" },
      target,
      now,
      verify,
      () => now,
    ),
  );
});
