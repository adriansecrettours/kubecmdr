import { test } from "node:test";
import assert from "node:assert/strict";
import { readCoverage } from "./cla-coverage.mjs";
import { externalApproved } from "./fixtures.mjs";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { githubAcceptance } from "./cla-github.mjs";
import { checkComment } from "./cla-comment.mjs";

const terms = Buffer.from("synthetic terms");
const revision = createHash("sha256").update(terms).digest("hex");
const repoId = 1493706001;
const acceptedAt = 1800000000000;
const date = new Date(acceptedAt).toISOString().replace(".000", "");
const body = `I agree to the kubecmdr CLA (SHA-256 ${revision}).`;
const root = "https://api.github.com/repos/dadasco/kubecmdr";

const env = {
  GITHUB_EVENT_NAME: "issue_comment",
  GITHUB_REPOSITORY: "dadasco/kubecmdr",
  GITHUB_REPOSITORY_ID: String(repoId),
  GITHUB_REF: "refs/heads/main",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/cla.yml@refs/heads/main",
};
function fixture() {
  const comment = {
    id: 101,
    node_id: "IC_test",
    body,
    user: { type: "User", id: 42 },
    issue_url: root + "/issues/8",
    created_at: date,
    updated_at: date,
    performed_via_github_app: null,
  };
  const event = {
    action: "created",
    repository: { id: repoId, full_name: "dadasco/kubecmdr" },
    issue: {
      number: 8,
      state: "open",
      pull_request: { url: root + "/pulls/8" },
    },
    sender: { type: "User", id: 42 },
    comment,
  };
  const current = structuredClone(comment);
  const node = {
    id: comment.node_id,
    body,
    isMinimized: false,
    lastEditedAt: null,
    editor: null,
    author: { __typename: "User", databaseId: 42 },
    pullRequest: { number: 8, repository: { databaseId: repoId } },
  };
  const records = new Map();
  const options = {
    terms,
    revision,
    effectiveAt: acceptedAt,
    now: () => acceptedAt,
    async call(path, method, payload) {
      if (path === "/repos/dadasco/kubecmdr/issues/comments/101")
        return current;
      assert.equal(path, "/graphql");
      assert.equal(method, "POST");
      assert.equal(payload.variables.id, comment.node_id);
      return { data: { node } };
    },
    async eligible(scope) {
      return (
        scope.repoId === repoId &&
        scope.authorId === 42 &&
        scope.prNumber === 8 &&
        scope.revision === revision
      );
    },
    async insert(key, value) {
      if (records.has(key)) return false;
      records.set(key, structuredClone(value));
      return true;
    },
    async invalidate(key) {
      records.set(key, { ...records.get(key), active: false });
    },
    async lookup(key) {
      return structuredClone(records.get(key));
    },
  };
  return { options, records, event, current, node };
}

test("capture once, minimize evidence and recheck the original PR on later reads", async () => {
  const { options, records, event, current } = fixture();
  const adapter = githubAcceptance(options);
  assert.equal(adapter.sentence, body);
  await adapter.handle(env, event);
  await assert.rejects(adapter.handle(env, event));
  assert.equal(records.size, 1);
  assert.ok(!JSON.stringify([...records.values()]).includes(body));
  const pair = await adapter.readComment(42, revision, 101, 8);
  checkComment(
    pair,
    { repoId, revision, acceptedAt, id: 42, commentId: 101, acceptancePR: 8 },
    acceptedAt,
  );
  await assert.rejects(adapter.readComment(42, revision, 101, 9));
  await assert.rejects(adapter.readComment(43, revision, 101, 8));
  current.body = "changed";
  await assert.rejects(adapter.readComment(42, revision, 101, 8));
});

for (const [name, alter] of Object.entries({
  unrelated: (f) => (f.options.eligible = async () => false),
  bytes: (f) => (f.options.terms = Buffer.from("other")),
  preAdoption: (f) => f.options.effectiveAt++,
  future: (f) => (f.options.now = () => acceptedAt - 1),
  closed: (f) => (f.event.issue.state = "closed"),
  sender: (f) => f.event.sender.id++,
  bot: (f) => (f.event.comment.user.type = "Bot"),
  fork: (f) => f.event.repository.id++,
  app: (f) => (f.current.performed_via_github_app = {}),
  moved: (f) => f.node.pullRequest.number++,
  differentRepo: (f) => f.node.pullRequest.repository.databaseId++,
  differentAuthor: (f) => f.node.author.databaseId++,
  minimized: (f) => (f.node.isMinimized = true),
  missingHistory: (f) => delete f.node.lastEditedAt,
  editedBack: (f) => (f.node.lastEditedAt = date),
  deleted: (f) =>
    (f.options.call = async () => {
      throw Error("private");
    }),
  partial: (f) =>
    (f.options.call = async (path) =>
      path === "/graphql"
        ? { data: { node: f.node }, errors: [{}] }
        : f.current),
})) {
  test("reject GitHub acceptance with " + name, async () => {
    const f = fixture();
    alter(f);
    await assert.rejects(
      async () => githubAcceptance(f.options).handle(env, f.event),
      { message: "GitHub CLA evidence unavailable" },
    );
    assert.equal(f.records.size, 0);
  });
}

test("ignore issues, quoted text and ordinary PR discussion", async () => {
  const { options, records, event } = fixture();
  const a = githubAcceptance(options);
  for (const text of ["thanks", "> " + body, body + " ", body + "\n"]) {
    await a.handle(env, {
      ...event,
      comment: { ...event.comment, body: text },
    });
  }
  delete event.issue.pull_request;
  await a.handle(env, event);
  assert.equal(records.size, 0);
});

test("reject replayed workflows, forks, wrong events and untrusted refs", async () => {
  const { options, records, event } = fixture();
  for (const k of Object.keys(env)) {
    await assert.rejects(
      githubAcceptance(options).handle({ ...env, [k]: "other" }, event),
    );
  }
  assert.equal(records.size, 0);
});

for (const action of ["edited", "deleted"])
  test(
    action + " invalidates signed coverage even if old body is restored",
    async () => {
      const { options, event } = fixture();
      const a = githubAcceptance(options);
      await a.handle(env, event);
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const pr = { ...externalApproved, repoId };
      const provider = {
        publicKey,
        agreement: revision,
        effectiveAt: acceptedAt,
        now: options.now,
        readComment: a.readComment,
        async request({ nonce, domain }) {
          const { verified, ...base } = externalApproved.cla.receipts[0];
          const receipt = {
            ...base,
            repoId,
            revision,
            acceptedAt,
            commentId: 101,
            acceptancePR: 8,
          };
          const payload = JSON.stringify({
            nonce,
            domain,
            issuedAt: acceptedAt,
            receipts: [receipt],
          });
          return {
            payload,
            signature: sign(null, Buffer.from(payload), privateKey),
          };
        },
      };
      assert.equal((await readCoverage(pr, provider))[0].verified, true);
      await a.handle(env, {
        ...event,
        action,
        sender: { id: 99 },
        comment: { id: 101 },
      });
      await assert.rejects(readCoverage(pr, provider), {
        message: "CLA coverage unavailable",
      });
      await assert.rejects(a.handle(env, event));
    },
  );

test("withdrawal during lookup cannot supply a valid confirmation", async () => {
  const { options, event } = fixture();
  const a = githubAcceptance(options);
  await a.handle(env, event);
  const reader = githubAcceptance({
    ...options,
    async call(...args) {
      await options.invalidate(repoId + "/101");
      return options.call(...args);
    },
  });
  await assert.rejects(reader.readComment(42, revision, 101, 8));
});
test("deletion arriving before creation prevents late acceptance", async () => {
  const { options, event } = fixture();
  const a = githubAcceptance(options);
  await a.handle(env, { ...event, action: "deleted" });
  await assert.rejects(a.handle(env, event));
});
