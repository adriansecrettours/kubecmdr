import { test } from "node:test";
import assert from "node:assert/strict";
import { readCoverage } from "./cla-coverage.mjs";
import { externalApproved, participationFixture } from "./fixtures.mjs";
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
    pullRequest: {
      createdAt: date,
      state: "OPEN",
      closedAt: null,
      mergedAt: null,
      timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] },
      number: 8,
      repository: { databaseId: repoId },
    },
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
      if (payload.variables.number === 8)
        return {
          data: {
            repository: {
              databaseId: repoId,
              pullRequest: participationFixture(date),
            },
          },
        };
      assert.equal(payload.variables.id, comment.node_id);
      return { data: { node } };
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

function participants() {
  const f = fixture();
  const pr = participationFixture(date);
  const commit = pr.commits.nodes[0].commit;
  const call = f.options.call;
  f.options.call = async (path, method, data) => {
    if (data?.variables?.number === 8) {
      assert.equal(path, "/graphql");
      assert.equal(method, "POST");
      return { data: { repository: { databaseId: repoId, pullRequest: pr } } };
    }
    return call(path, method, data);
  };
  return { ...f, pr, commit };
}

for (const role of ["submitter", "author", "coauthor"])
  test("resolve " + role + " from a complete signed PR", async () => {
    const { options, pr, commit, event, records } = participants();
    if (role !== "coauthor") commit.authors.nodes[1].user.databaseId = 43;
    if (role === "submitter") pr.author.databaseId = 42;
    if (role === "author")
      commit.author.user.databaseId =
        commit.authors.nodes[0].user.databaseId =
        commit.signature.signer.databaseId =
          42;
    await githubAcceptance(options).handle(env, event);
    assert.equal(records.size, 1);
  });
for (const [reason, alter] of Object.entries({
  unrelated: (f) => (f.commit.authors.nodes[1].user.databaseId = 43),
  closed: (f) => (f.pr.state = "CLOSED"),
  wrongBase: (f) => (f.pr.baseRefName = "other"),
  missingHead: (f) => (f.pr.headRefOid = "c".repeat(40)),
  partial: (f) => (f.pr.commits.pageInfo.hasNextPage = true),
  incomplete: (f) => f.commit.authors.totalCount++,
  unlinked: (f) => (f.commit.authors.nodes[1].user = null),
  missingTrailerAuthor: (f) =>
    (f.commit.message += "\nCo-authored-by: Unknown"),
  wrongSigner: (f) => f.commit.signature.signer.databaseId++,
  unverified: (f) => (f.commit.signature.isValid = false),
  stale: (f) => (f.options.now = () => acceptedAt + 900001),
})) {
  test("decline confirmation for " + reason, async () => {
    const f = participants();
    alter(f);
    await assert.rejects(githubAcceptance(f.options).handle(env, f.event), {
      message: "GitHub CLA evidence unavailable",
    });
    assert.equal(f.records.size, 0);
  });
}
test("creation deadline only limits intake and never prevents later withdrawal", async () => {
  const { options, event } = fixture();
  let time = acceptedAt;
  options.now = () => time;
  const a = githubAcceptance(options);
  await a.handle(env, event);
  time += 86400000;
  await a.readComment(42, revision, 101, 8);
  await a.handle(env, { ...event, action: "deleted" });
  await assert.rejects(a.readComment(42, revision, 101, 8));
});

test("do not persist a confirmation that went stale during a GitHub read", async () => {
  const { options, records, event } = participants();
  let time = acceptedAt;
  options.now = () => time;
  const read = options.call;
  options.call = async (...args) => {
    const response = await read(...args);
    if (response.data?.node) time += 900001;
    return response;
  };
  await assert.rejects(githubAcceptance(options).handle(env, event));
  assert.equal(records.size, 0);
});

const instant = (seconds) =>
  new Date(acceptedAt + seconds * 1000).toISOString().replace(".000", "");
const closed = { __typename: "ClosedEvent", createdAt: instant(-10) };
const reopened = { __typename: "ReopenedEvent", createdAt: instant(-5) };
const merged = { __typename: "MergedEvent", createdAt: instant(5) };
const end = { __typename: "ClosedEvent", createdAt: instant(5) };
function lifecycle(pr, events, state = "OPEN") {
  Object.assign(pr, {
    createdAt: instant(-20),
    state,
    mergedAt: state === "MERGED" ? instant(5) : null,
    closedAt: state === "OPEN" ? null : instant(5),
    timelineItems: { pageInfo: { hasNextPage: false }, nodes: events },
  });
}
test("a later merge does not erase confirmation while open", async () => {
  const { options, node, event } = fixture();
  const a = githubAcceptance(options);
  await a.handle(env, event);
  options.now = () => acceptedAt + 10000;
  lifecycle(node.pullRequest, [closed, reopened, merged, end], "MERGED");
  await githubAcceptance(options).readComment(42, revision, 101, 8);
});
for (const [label, change] of Object.entries({
  closedAtConfirmation: (p) =>
    lifecycle(p, [closed, { ...reopened, createdAt: instant(1) }]),
  sameSecond: (p) => lifecycle(p, [closed, { ...reopened, createdAt: date }]),
  truncated: (p) => (p.timelineItems.pageInfo.hasNextPage = true),
  missingClose: (p) => lifecycle(p, [], "CLOSED"),
  missingReopen: (p) => lifecycle(p, [closed]),
  unknown: (p) =>
    lifecycle(p, [{ __typename: "Other", createdAt: instant(-2) }]),
  reordered: (p) =>
    lifecycle(p, [closed, { ...reopened, createdAt: instant(-15) }]),
  missingHistory: (p) => delete p.timelineItems,
  mergedEarly: (p) =>
    lifecycle(p, [{ ...merged, createdAt: instant(-1) }], "MERGED"),
  future: (p) =>
    lifecycle(p, [{ ...closed, createdAt: instant(20) }], "CLOSED"),
})) {
  test(
    "reject confirmation with " + label + " lifecycle evidence",
    async () => {
      const { options, event, node, records } = fixture();
      lifecycle(node.pullRequest, []);
      change(node.pullRequest);
      options.now = () => acceptedAt + 10000;
      await assert.rejects(githubAcceptance(options).handle(env, event));
      assert.equal(records.size, 0);
    },
  );
}

test("later reads reject newly discovered closure at confirmation", async () => {
  const { options, node, event } = fixture();
  await githubAcceptance(options).handle(env, event);
  options.now = () => acceptedAt + 10000;
  lifecycle(node.pullRequest, [closed, { ...reopened, createdAt: instant(2) }]);
  await assert.rejects(
    githubAcceptance(options).readComment(42, revision, 101, 8),
  );
});

test("production intake joins policy App output to an eligible fork, verifies once and permits withdrawal without an invitation", async () => {
  const { readFileSync } = await import("node:fs");
  const { approved } = await import("./cla-activation.mjs");
  const { intakeAdapter } = await import("./cla-intake.mjs");
  const { reviewClient } = await import("./native.mjs");
  const { revision: scope } = await import("./github.mjs");
  const { event, node, current, options, records } = fixture();
  const fork = { id: 123 },
    base = { id: repoId };
  const config = {
    repoId,
    maintainerId: 152498,
    organizationId: 206176390,
    issuer: 15368,
    appId: 6214250,
    releaseId: 6214253,
    installationId: 7,
    trustedBase: "a".repeat(40),
    collection: true,
  };
  const rows = [];
  const api = async (path, method, payload) => {
    if (path === "pulls/8")
      return {
        number: 8,
        state: "open",
        draft: false,
        user: { id: 42 },
        created_at: date,
        base: { ref: "main", sha: config.trustedBase, repo: base },
        head: { ref: "topic", repo: fork, sha: "b".repeat(40) },
      };
    if (path.startsWith("commits/"))
      return { total_count: rows.length, check_runs: rows };
    if (method === "POST" && path === "check-runs")
      rows.push({
        ...payload,
        completed_at: date,
        id: 1,
        app: { id: config.appId },
      });
    else if (method === "PATCH" && path === "check-runs/1")
      Object.assign(rows[0], payload, { completed_at: date });
    else assert.fail(path);
    return rows[0];
  };
  api.claParticipants = async () => ({
    createdAt: acceptedAt,
    sourceRepoId: fork.id,
    baseSha: config.trustedBase,
    headSha: "b".repeat(40),
    isDraft: false,
    contributors: new Set([40, 41, 42]),
  });
  const client = reviewClient(api, config, {});
  const pr = await client.read(repoId, 8);
  const publish = () =>
    client.publish({
      ...scope(pr),
      name: "kubecmdr-policy",
      appId: config.appId,
      conclusion: "failure",
    });
  await publish();
  assert.equal(rows[0].conclusion, "failure");
  const settings = {
    policy: approved,
    terms: readFileSync("CLA.md"),
    notice: readFileSync("docs/contributor-privacy.md"),
    now: options.now,
    store: options,
    call: async (path, method, payload) => {
      if (path.includes("/check-runs?"))
        return { total_count: rows.length, check_runs: rows };
      const response = await options.call(path, method, payload);
      if (payload?.variables?.number === 8)
        Object.assign(response.data.repository.pullRequest, {
          baseRefOid: config.trustedBase,
          headRepository: { databaseId: fork.id },
          isDraft: false,
        });
      return response;
    },
  };
  const adapter = intakeAdapter(settings);
  assert.ok(rows[0].output.summary.includes(adapter.sentence));
  event.comment.body = current.body = node.body = adapter.sentence;
  config.collection = false;
  await publish();
  await assert.rejects(adapter.handle(env, event));
  assert.equal(records.size, 0);
  config.collection = true;
  await publish();
  await adapter.handle(env, event);
  assert.equal(records.size, 1);
  const { readback } = await import("./cla-readback.mjs");
  const runtime = {
    ...env,
    GITHUB_JOB: "verify",
    GITHUB_SHA: config.trustedBase,
    GITHUB_WORKFLOW_SHA: config.trustedBase,
    CLA_COLLECTION_ENABLED: "true",
  };
  const read = {
    ...settings,
    store: { lookup: options.lookup },
    record: readFileSync("docs/cla-activation.md"),
    call: async (path, ...args) =>
      path.endsWith("/branches/main")
        ? { protected: true, commit: { sha: config.trustedBase } }
        : settings.call(path, ...args),
  };
  const verify = () => readback(runtime, event, read);
  await verify();
  for (const change of [
    { GITHUB_JOB: "intake" },
    { CLA_COLLECTION_ENABLED: "false" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_SHA: "c".repeat(40) },
  ])
    await assert.rejects(readback({ ...runtime, ...change }, event, read));
  await assert.rejects(
    readback(
      runtime,
      { ...event, comment: { ...event.comment, node_id: "other" } },
      read,
    ),
  );
  let reads = 0;
  await assert.rejects(
    readback(runtime, event, {
      ...read,
      store: { lookup: (key) => (++reads === 4 ? null : options.lookup(key)) },
    }),
  );
  assert.equal(reads, 4);
  const valid = api.claParticipants;
  for (const invalid of [
    async () => {
      throw Error();
    },
    async () => ({ ...(await valid()), contributors: new Set([152498]) }),
    async () => ({ ...(await valid()), headSha: "d".repeat(40) }),
  ]) {
    api.claParticipants = invalid;
    await publish();
    assert.doesNotMatch(rows[0].output.summary, /I agree/);
    await assert.rejects(verify());
  }
  api.claParticipants = valid;
  await publish();
  await verify();
  config.collection = false;
  await publish();
  await adapter.handle(env, { ...event, action: "deleted" });
  assert.equal(records.get(repoId + "/101").active, false);
  assert.equal(rows[0].conclusion, "failure");
});
