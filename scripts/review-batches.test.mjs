import { test } from "node:test";
import assert from "node:assert/strict";
import { planReview } from "../governance/batches.mjs";
import { actionReview } from "../governance/openai.mjs";

const rev = {
  repoId: 1,
  sourceRepoId: 1,
  prNumber: 2,
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
};
const side = (text) => ({ mode: "100644", text });
const large = "fn example() {}\n".repeat(7000);
const files = [
  { path: "src/Thing.tsx", before: side("old"), after: side("new") },
  { path: "src/Thing.test.tsx", before: null, after: side("test") },
  {
    path: "test/huge.rs",
    before: side(large + "old\n"),
    after: side(large + "new\n"),
  },
  { path: "docs/old.md", before: side("obsolete"), after: null },
];
const diff = { ...rev, complete: true, text: JSON.stringify(files) };

test("bounded contextual inputs preserve both sides, paired tests and the whole patch", () => {
  const plan = planReview(rev, files);
  assert.deepEqual(plan, planReview(rev, files));
  assert.ok(plan.length > 2);
  for (const input of plan)
    assert.ok(Buffer.byteLength(JSON.stringify(input)) <= 96000);
  const last = plan.pop();
  assert.match(JSON.stringify(last.patch), /-old/);
  assert.match(JSON.stringify(last.patch), /\+new/);
  assert.ok(
    plan.some(
      (p) => p.files.filter((f) => f.path.includes("Thing")).length === 2,
    ),
  );
  for (const f of files) {
    const parts = plan.flatMap((p) => p.files.filter((x) => x.path === f.path));
    assert.ok(parts.length);
    for (const k of ["before", "after"]) {
      if (!f[k]) assert.ok(parts.every((p) => p[k] === null));
      else assert.equal(parts.map((p) => p[k].text).join(""), f[k].text);
    }
  }
});

function fixture(fail = 0, wrongBatch = false) {
  const rows = [],
    calls = [];
  async function api(path, method, payload) {
    if (!method)
      return { total_count: rows.length, check_runs: structuredClone(rows) };
    if (method === "POST") rows.push({ id: 42, app: { id: 5 }, ...payload });
    else Object.assign(rows[0], payload);
    return rows[0];
  }
  const run = actionReview(
    api,
    { repoId: 1, appId: 5 },
    { OPENAI_API_KEY: "fixture", OPENAI_MODEL: "test" },
    async (_, options) => {
      const input = JSON.parse(JSON.parse(options.body).input);
      calls.push(input);
      assert.equal(rows[0].status, "in_progress");
      const verdict = calls.length === fail ? "fail" : "pass";
      const value = {
        headSha: rev.headSha,
        batch: wrongBatch ? input.batch + 1 : input.batch,
        verdict,
        findings: verdict === "fail" ? "issue" : "",
      };
      return {
        ok: true,
        json: async () => ({
          id: "test",
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              status: "completed",
              content: [{ type: "output_text", text: JSON.stringify(value) }],
            },
          ],
        }),
      };
    },
  );
  return { run, calls, rows };
}
test("every part and cross-check must pass, exact receipt prevents duplicate charges", async () => {
  const total = planReview(rev, files).length;
  for (const fail of [0, 2, total]) {
    const { run, calls } = fixture(fail);
    for (let i = 0; i < 2; i++)
      assert.equal(
        (await run(rev, diff, async () => {})).conclusion,
        fail ? "failure" : "success",
      );
    assert.equal(calls.length, fail || total);
    await assert.rejects(
      run(
        rev,
        { ...diff, text: diff.text.replace("obsolete", "updated") },
        async () => {},
      ),
    );
    assert.equal(calls.length, fail || total);
  }
});
test("stale revision or oversized patch stops further disclosure", async () => {
  const { run, calls } = fixture();
  let checks = 0;
  await assert.rejects(run(rev, diff, async () => assert.ok(++checks < 2)));
  assert.equal(calls.length, 1);
  assert.equal((await run(rev, diff, async () => {})).conclusion, "failure");
  const other = fixture();
  await assert.rejects(
    other.run(rev, {
      ...diff,
      text: JSON.stringify([{ path: "big", before: null, after: side(large) }]),
    }),
  );
  assert.equal(other.calls.length, 0);
  assert.equal(other.rows.length, 0);
});

test("reject a pass for another batch and never repeat an interrupted plan", async () => {
  const { run, calls, rows } = fixture(0, true);
  await assert.rejects(run(rev, diff, async () => {}));
  assert.equal(rows[0].conclusion, "failure");
  assert.equal((await run(rev, diff, async () => {})).conclusion, "failure");
  assert.equal(calls.length, 1);
});

test("enforce total, file, batch and unsplittable line limits before dispatch", () => {
  const file = (path, text) => ({
    path,
    before: side(text),
    after: side(text + "a\n"),
  });
  assert.throws(() => planReview(rev, [file("huge", "a\n".repeat(300000))]));
  assert.throws(() =>
    planReview(
      rev,
      Array.from({ length: 101 }, (_, i) => file(String(i), "")),
    ),
  );
  const many = Array.from({ length: 17 }, (_, i) =>
    file(String(i), "x".repeat(25000) + "\n"),
  );
  // The small patch must fit so only the number of detail batches blocks it.
  for (const item of many) {
    item.before.text += "a\nb\nc\nd\n";
    item.after.text = item.before.text + "added\n";
  }
  assert.equal(planReview(rev, many.slice(0, 16)).length, 17);
  assert.throws(() => planReview(rev, many));
  assert.throws(() =>
    planReview(rev, [file("long", "z".repeat(98000) + "\na\nb\nc\nd\n")]),
  );
});

test("paired chunks align unchanged declarations and preserve Unicode line offsets", () => {
  const original = Array.from(
    { length: 1900 },
    (_, i) => "fn example_" + i + "() { /* 🧪 */ }\n",
  ).join("");
  const updated = "// intro\n".repeat(120) + original;
  const plan = planReview(rev, [
    { path: "a.rs", before: side(original), after: side(updated) },
  ]);
  const parts = plan.slice(0, -1).flatMap((x) => x.files);
  assert.ok(parts.length > 1);
  assert.equal(
    parts[1].before.text.split("\n")[0],
    parts[1].after.text.split("\n")[0],
  );
  for (const k of ["before", "after"]) {
    let line = 1;
    for (const part of parts) {
      assert.equal(part[k].startLine, line);
      line += part[k].text.split("\n").length - 1;
    }
  }
});
