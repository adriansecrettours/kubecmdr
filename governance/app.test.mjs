import assert from "node:assert/strict";
import { test } from "node:test";
import { createHmac } from "node:crypto";
import { reconcile, webhook, refresh } from "./app.mjs";
import { openAI } from "./openai.mjs";
import { solo, externalApproved } from "./fixtures.mjs";

const digest =
  "23025152fdd5fb5eb6ebd3871909c6785edb824743f3f319b9daf45ce0379019";
const revision = {
  repoId: 1,
  sourceRepoId: 1,
  prNumber: 12,
  headSha: solo.headSha,
  baseSha: solo.baseSha,
};
function fixture(source = solo) {
  const state = structuredClone(source);
  const binding = { issuer: 2, runId: 51, attempt: 1 };
  state.run = {
    ...state.automated,
    ...binding,
    path: ".github/workflows/quality.yml",
    digest,
    event: "pull_request",
    isolated: true,
  };
  state.jobs = state.checks.map((job, index) => ({
    ...job,
    ...binding,
    id: index + 1,
  }));
  state.receipts = state.cla.receipts;
  state.open = [state.prNumber];
  const events = [];
  return {
    state,
    events,
    config: {
      repoId: 1,
      appId: 3,
      issuer: 2,
      maintainerId: 10,
      claRevision: source.cla.enabled ? "fixture-v1" : null,
      secret: "fixture",
    },
    now: () => solo.now,
    async read() {
      return structuredClone(state);
    },
    async page(repo, pr, key, cursor) {
      const rows = state[key];
      return {
        items: structuredClone(rows.slice(cursor ?? 0, (cursor ?? 0) + 1)),
        next: (cursor ?? 0) + 1 < rows.length ? (cursor ?? 0) + 1 : null,
      };
    },
    async publish(check) {
      events.push(check);
      return check;
    },
    async review() {
      return structuredClone(state.automated);
    },
  };
}

test("invalidate first and publish a bound success after all job pages", async () => {
  const c = fixture();
  await reconcile(1, 12, c);
  assert.deepEqual(
    c.events.map((e) => e.conclusion),
    ["failure", "success"],
  );
  assert.deepEqual(c.events.at(-1), {
    ...revision,
    appId: 3,
    name: "kubecmdr-policy",
    conclusion: "success",
  });
});

for (const [label, change] of Object.entries({
  "wrong issuer": (s) => (s.jobs[5].issuer = 7),
  "another attempt": (s) => s.jobs[0].attempt++,
  "wrong run": (s) => s.jobs[1].runId++,
  "repeated job id": (s) => (s.jobs[2].id = 1),
  "replaced workflow": (s) => (s.run.digest = "f".repeat(64)),
  "wrong workflow path": (s) => (s.run.path = "untrusted.yml"),
  "stale run": (s) => (s.run.headSha = "d".repeat(40)),
  "nonisolated runner": (s) => (s.run.isolated = false),
  "failed Windows job": (s) => (s.jobs[3].conclusion = "failure"),
  "second page branch reuse": (s) =>
    (s.merged = [
      [2, s.name],
      [1, s.name],
    ]),
  "competing PR": (s) => (s.competing = [25]),
  "wrong provider revision": (s) => s.automated.prNumber++,
  "unknown maintainer": (s) => s.maintainerId++,
})) {
  test(label, async () => {
    const c = fixture();
    change(c.state);
    await reconcile(1, 12, c);
    assert.deepEqual(
      c.events.map((e) => e.conclusion),
      ["failure"],
    );
  });
}

test("missing provider cannot inherit automated evidence from snapshot", async () => {
  const c = fixture();
  delete c.review;
  await reconcile(1, 12, c);
  assert.deepEqual(
    c.events.map((e) => e.conclusion),
    ["failure"],
  );
});

test("incomplete pagination and publication by another App stop evaluation", async () => {
  for (const patch of [
    { page: async () => ({ items: [], next: 1 }) },
    { publish: async (check) => ({ ...check, appId: 4 }) },
  ]) {
    const c = Object.assign(fixture(), patch);
    await assert.rejects(reconcile(1, 12, c));
    assert.ok(!c.events.some((e) => e.conclusion === "success"));
  }
});

test("live dismissal overrides a delayed approval delivery and CLA revocation blocks retry", async () => {
  const c = fixture(externalApproved);
  await reconcile(1, 13, c);
  assert.equal(c.events.at(-1).conclusion, "success");
  c.state.reviews[0].dismissed = true;
  await deliver(c);
  assert.equal(c.events.at(-1).conclusion, "failure");
  c.state.reviews[0].dismissed = false;
  c.state.receipts[0].revoked = true;
  await refresh(1, c);
  assert.equal(c.events.at(-1).conclusion, "failure");
});

test("live head movement during review invalidates both heads", async () => {
  const c = fixture();
  c.review = async () => {
    c.state.headSha = "c".repeat(40);
    return solo.automated;
  };
  await reconcile(1, 12, c);
  assert.deepEqual(
    c.events.map((e) => [e.headSha, e.conclusion]),
    [
      [solo.headSha, "failure"],
      ["c".repeat(40), "failure"],
    ],
  );
});

test("re-read competing PRs during serialized retries", async () => {
  const c = fixture();
  let active = 0,
    peak = 0;
  c.review = async () => {
    peak = Math.max(peak, ++active);
    await new Promise(setImmediate);
    active--;
    c.state.competing.push(90);
    return solo.automated;
  };
  await Promise.all([reconcile(1, 12, c), reconcile(1, 12, c)]);
  assert.equal(peak, 1);
  assert.ok(!c.events.some((e) => e.conclusion === "success"));
});

async function deliver(c, signature) {
  const raw = Buffer.from(
    JSON.stringify({ repository: { id: 1 }, review: { state: "approved" } }),
  );
  const signed =
    "sha256=" + createHmac("sha256", "fixture").update(raw).digest("hex");
  const claims = new Set();
  c.claim ??= (key) => {
    if (claims.has(key)) return false;
    claims.add(key);
    return true;
  };
  return webhook(raw, signature ?? signed, c);
}
test("authenticate raw body and refuse replay before reconciliation", async () => {
  const c = fixture();
  await assert.rejects(deliver(c, "sha256=" + "0".repeat(64)));
  assert.equal(c.events.length, 0);
  await deliver(c);
  await assert.rejects(deliver(c));
  assert.equal(c.events.length, 2);
});

test("OpenAI disabled by default, explicit pass requires current complete diff and strict output", async () => {
  let request;
  const response = {
    id: "resp_fixture",
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        status: "completed",
        content: [
          {
            type: "output_text",
            text: JSON.stringify({ headSha: solo.headSha, verdict: "pass" }),
          },
        ],
      },
    ],
  };
  const options = {
    model: "fixture",
    responses: {
      async create(body) {
        request = body;
        return response;
      },
    },
    now: () => solo.now,
  };
  const diff = { ...revision, complete: true, text: "synthetic change" };
  await assert.rejects(openAI(options)(revision, diff));
  options.enabled = true;
  await assert.rejects(openAI(options)(revision, { ...diff, complete: false }));
  assert.equal(request, undefined);
  const review = openAI(options);
  const result = await review(revision, diff);
  assert.equal(result.conclusion, "success");
  assert.equal(result.headSha, solo.headSha);
  assert.ok(result.expiresAt > solo.now);
  assert.equal(request.store, false);
  assert.equal(request.text.format.strict, true);
  assert.equal(request.text.format.type, "json_schema");
  assert.match(request.input, /synthetic change/);
  for (const text of [
    "{}",
    "not JSON",
    JSON.stringify({ headSha: solo.baseSha, verdict: "pass" }),
    JSON.stringify({ headSha: solo.headSha, verdict: "pass", blocking: true }),
  ]) {
    response.output[0].content[0].text = text;
    await assert.rejects(review(revision, diff));
  }
  response.output[0].content[0].text = JSON.stringify({
    headSha: solo.headSha,
    verdict: "fail",
  });
  assert.equal((await review(revision, diff)).conclusion, "failure");
  response.status = "incomplete";
  await assert.rejects(review(revision, diff));
});

test("mixed attempts cannot be filtered into a successful run", async () => {
  const c = fixture();
  c.state.jobs.push({
    ...c.state.jobs[0],
    id: 99,
    attempt: 4,
    conclusion: "failure",
  });
  await reconcile(1, 12, c);
  assert.equal(c.events.at(-1).conclusion, "failure");
});

test("approval expiring during final read cannot pass", async () => {
  const c = fixture();
  let reads = 0;
  c.read = async () => {
    reads++;
    return structuredClone(c.state);
  };
  c.now = () => (reads === 3 ? solo.automated.expiresAt : solo.now);
  await reconcile(1, 12, c);
  assert.equal(c.events.at(-1).conclusion, "failure");
});

test("provider gets a revision-bound diff from the trusted client", async () => {
  const c = fixture();
  c.diff = async (target) => ({ ...target, text: "fixture", complete: true });
  c.review = openAI({
    enabled: true,
    model: "fixture",
    now: c.now,
    responses: {
      create: async () => ({
        id: "resp_fixture",
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  headSha: solo.headSha,
                  verdict: "pass",
                }),
              },
            ],
          },
        ],
      }),
    },
  });
  await reconcile(1, 12, c);
  assert.equal(c.events.at(-1).conclusion, "success");
});
