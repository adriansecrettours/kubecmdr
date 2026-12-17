import { test } from "node:test";
import assert from "node:assert/strict";
import { actionReview } from "../governance/openai.mjs";

const rev = {
  headSha: "a".repeat(40),
  baseSha: "b".repeat(40),
  prNumber: 76,
  repoId: 1,
  sourceRepoId: 1,
};
const text = "one line\n".repeat(6500);
const file = {
  path: "example",
  before: { mode: "100644", text },
  after: { mode: "100644", text: text + "end\n" },
};
const diff = { ...rev, complete: true, text: JSON.stringify([file]) };
const secret = "private-error-text";

for (const [label, response] of [
  [
    "output token limit",
    {
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    },
  ],
  ["invalid response", { status: "completed", output: [] }],
  ["request rejected", null],
  ["rate or quota limit", 429],
  [
    "incomplete response",
    { status: "incomplete", incomplete_details: { reason: secret } },
  ],
  [
    "invalid verdict",
    {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: secret }],
        },
      ],
    },
  ],
  [
    "revision or batch mismatch",
    {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: "{}" }],
        },
      ],
    },
  ],
  ["transport", undefined],
  ["revision check", false],
]) {
  test("review stops safely on " + label, async () => {
    const rows = [],
      calls = [];
    async function api(path, method, data) {
      if (!method)
        return { total_count: rows.length, check_runs: structuredClone(rows) };
      if (method === "POST") rows.push({ id: 1, app: { id: 2 }, ...data });
      else Object.assign(rows[0], data);
      return rows[0];
    }
    const run = actionReview(
      api,
      { repoId: 1, appId: 2 },
      { OPENAI_MODEL: "gpt-5.5-2026-04-23", OPENAI_API_KEY: secret },
      async (_, options) => {
        calls.push(JSON.parse(options.body));
        if (response === undefined) throw new Error(secret);
        return {
          ok: response !== null && response !== 429,
          status: response === 429 ? 429 : undefined,
          json: async () => ({ id: secret, ...response }),
        };
      },
    );
    const check = async () => {
      if (response === false) throw Error(secret);
    };
    await assert.rejects(run(rev, diff, check));
    assert.equal(rows[0].conclusion, "failure");
    assert.ok(rows[0].output.summary.includes(label), rows[0].output.summary);
    assert.ok(!JSON.stringify(rows).includes(secret));
    assert.equal((await run(rev, diff, check)).conclusion, "failure");
    assert.equal(calls.length, response === false ? 0 : 1);
    if (calls.length) {
      assert.deepEqual(calls[0].reasoning, { effort: "low" });
      assert.equal(calls[0].max_output_tokens, 3000);
      assert.deepEqual(calls[0].text.format.schema.properties.headSha.enum, [
        rev.headSha,
      ]);
    }
  });
}
