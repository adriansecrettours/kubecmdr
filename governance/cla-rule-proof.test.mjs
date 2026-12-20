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

test("administrator checks the staged exception and active readers reject drift", async () => {
  const { authorityState } = await import("./cla-rule-proof.mjs");
  const { authorityPreview } = await import("./cla-merge-audit.mjs");
  const authority = 30037113;
  const rule = {
    ...authorityPreview({
      main: 29527607,
      authority,
      policy: 6214250,
      release: 6214253,
      merger: 6296080,
      bot: 371003947,
    }).authority,
    id: authority,
    source: "dadasco/kubecmdr",
    source_type: "Repository",
    updated_at: new Date(now).toISOString(),
    enforcement: "disabled",
  };
  const rows = sample().rules.map((r) => ({
    type: r.type,
    ruleset_id: 29527607,
    ruleset_source_type: "Repository",
  }));
  const api = async (p) => (p === "rulesets/30037113" ? rule : rows);
  assert.equal(await authorityState(api, true), "staged");
  const actors = rule.bypass_actors;
  delete rule.bypass_actors;
  await assert.rejects(authorityState(api, true));
  rule.bypass_actors = actors;
  rule.enforcement = "active";
  await assert.rejects(authorityState(api, true));
  rows.push({
    type: "update",
    ruleset_id: authority,
    ruleset_source_type: "Repository",
  });
  assert.equal(await authorityState(api, true), await authorityState(api));
  rule.bypass_actors[0].bypass_mode = "always";
  await assert.rejects(authorityState(api));
  rows.pop();
  rows.pop();
  await assert.rejects(authorityState(api));
});
