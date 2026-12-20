import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { githubApprovals, approvalMessage } from "./cla-approvals.mjs";
const key = "a".repeat(64),
  digest = "b".repeat(64),
  oid = "c".repeat(40);
const keyId = "1234567890ABCDEF";
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pin = publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");
const windowId = "e".repeat(64);
function fixture() {
  const proof = {
    digest,
    signature: sign(null, approvalMessage(key, digest, windowId), privateKey),
  };

  const signature = {
    __typename: "GpgSignature",
    state: "VALID",
    isValid: true,
    keyId,
    signer: { databaseId: 152498 },
  };
  const blob = {
    __typename: "Blob",
    byteSize: 61,
    isTruncated: false,
    isBinary: false,
    text: pin + "\n",
  };
  const commit = {
    __typename: "Commit",
    oid,
    tree: { entries: [{ name: "custodian.pub" }] },
    author: { user: { databaseId: 152498 } },
    signature,
    file: { mode: 33188, type: "blob", object: blob },
  };
  const repo = {
    databaseId: 77,
    owner: { __typename: "Organization", databaseId: 206176390 },
    name: "kubecmdr-cla-approvals",
    visibility: "PRIVATE",
    isArchived: false,
    isFork: false,
    isDisabled: false,
    defaultBranchRef: { name: "main", target: commit },
  };
  const response = { data: { repository: repo } };
  let reads = 0;
  const options = {
    repositoryId: 77,
    keyId,
    currentCommit: Object.assign(async () => oid, { binding: () => windowId }),
    pin,
    readProof: async () => proof,
    call: async (path, method, payload) => {
      reads++;
      assert.equal(path, "/graphql");
      assert.equal(method, "POST");
      assert.deepEqual(payload.variables, { path: "custodian.pub" });
      assert.match(payload.query, /file\(path:\s*\$path\)/);
      return response;
    },
  };
  return {
    proof,
    options,
    repo,
    commit,
    blob,
    signature,
    response,
    reads: () => reads,
    read: () => githubApprovals(options)(key),
  };
}
test("read only signed approval digests and never cache a revoked result", async () => {
  const f = fixture();
  const read = githubApprovals(f.options);
  assert.equal(await read(key), digest);
  f.commit.file = null;
  await assert.rejects(read(key));
  assert.equal(f.reads(), 2);
});
for (const [label, alter] of Object.entries({
  legacyDigest: (f) => {
    f.blob.text = digest + "\n";
    f.blob.byteSize = 65;
  },
  wrongPin: (f) => (f.options.pin = "A".repeat(60)),
  substitutedDigest: (f) => (f.proof.digest = "d".repeat(64)),
  badSignature: (f) => (f.proof.signature[5] ^= 1),
  renewedWindow: (f) =>
    (f.options.currentCommit.binding = () => "1".repeat(64)),
  lostProof: (f) => (f.options.readProof = async () => null),
  unrelatedGitFile: (f) => f.commit.tree.entries.push({ name: "v1" }),
  wrongRepository: (f) => f.repo.databaseId++,
  wrongOrganization: (f) => f.repo.owner.databaseId++,
  public: (f) => (f.repo.visibility = "PUBLIC"),
  fork: (f) => (f.repo.isFork = true),
  archived: (f) => (f.repo.isArchived = true),
  disabled: (f) => (f.repo.isDisabled = true),
  branch: (f) => (f.repo.defaultBranchRef.name = "test"),
  rollback: (f) => (f.commit.oid = "d".repeat(40)),
  unpinned: (f) => (f.options.currentCommit = async () => null),
  withdrawn: (f) => {
    let i = 0;
    f.options.currentCommit = Object.assign(
      async () => (++i === 1 ? oid : null),
      { binding: () => windowId },
    );
  },
  otherAuthor: (f) => f.commit.author.user.databaseId++,
  wrongSigner: (f) => f.signature.signer.databaseId++,
  wrongKey: (f) => (f.signature.keyId = "ABCDEF1234567890"),
  unsigned: (f) => (f.commit.signature = null),
  invalid: (f) => (f.signature.isValid = false),
  expired: (f) => (f.signature.state = "EXPIRED_KEY"),
  symlink: (f) => (f.commit.file.mode = 40960),
  large: (f) => f.blob.byteSize++,
  binary: (f) => (f.blob.isBinary = true),
  truncated: (f) => (f.blob.isTruncated = true),
  extra: (f) => (f.blob.text += "private"),
  partial: (f) => (f.response.errors = [{ message: "private" }]),
  outage: (f) =>
    (f.options.call = async () => {
      throw Error("private diagnostic");
    }),
}))
  test("reject " + label + " without exposing decision metadata", async () => {
    const f = fixture();
    alter(f);
    await assert.rejects(f.read(), { message: "CLA approval unavailable" });
  });
test("reject untrusted path before access", async () => {
  const f = fixture();
  await assert.rejects(githubApprovals(f.options)("../CLA.md"));
  assert.equal(f.reads(), 0);
});

test("a known digest cannot authorize another lookup or survive proof deletion", async () => {
  const f = fixture();
  const read = githubApprovals(f.options);
  await assert.rejects(read("d".repeat(64)));
  assert.equal(await read(key), digest);
  f.proof.signature.fill(0);
  await assert.rejects(read(key));
});

test("a detached proof requires the same live window on both sides of the lookup", async () => {
  const { approvalValue, approvalWindow } = await import("./cla-window.mjs");
  const { createHash } = await import("node:crypto");
  const now = 1800000000000;
  const f = fixture();
  let value = approvalValue(oid, now);
  const reader = () =>
    approvalWindow({
      recoveryCutoff: async () => 1,
      expected: oid,
      now: () => now,
      get: async () => ({
        name: "CLA_APPROVAL_WINDOW",
        value,
        updated_at: new Date(now).toISOString(),
      }),
    });
  function issue() {
    const binding = createHash("sha256")
      .update(JSON.stringify(["kubecmdr/cla-binding/v2", value, now, 1]))
      .digest("hex");
    f.proof.signature = sign(
      null,
      approvalMessage(key, digest, binding),
      privateKey,
    );
  }
  issue();
  f.options.currentCommit = reader();
  assert.equal(await f.read(), digest);
  value = approvalValue(oid, now);
  f.options.currentCommit = reader();
  await assert.rejects(f.read());
  issue();
  f.options.readProof = async () => {
    value = "suspended";
    return f.proof;
  };
  await assert.rejects(f.read());
});

test("bind the verified public key to the approved signed tree without reading proofs", async () => {
  const { verifyCustodianPin } = await import("./cla-approvals.mjs");
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256")
    .update(JSON.stringify(["kubecmdr/cla-custodian/v1", 77, oid, keyId, pin]))
    .digest("hex");
  const probe = (f) => verifyCustodianPin(f.options.call, 77, hash);
  await probe(fixture());
  for (const mutate of [
    (f) => (f.signature.isValid = false),
    (f) => (f.commit.oid = "d".repeat(40)),
    (f) => (f.signature.keyId = "B".repeat(16)),
    (f) => (f.blob.text = "A".repeat(60) + "\n"),
    (f) => (f.repo.visibility = "PUBLIC"),
    (f) => f.commit.tree.entries.push({ name: "extra" }),
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(probe(f));
  }
});

test("bind a private proof to one key, signed tip, recovery epoch and live window", async () => {
  const { bindApproval } = await import("./cla-authority.mjs");
  const { approvalValue, approvalWindow } = await import("./cla-window.mjs");
  const { createHash } = await import("node:crypto");
  const hash = (fields) =>
    createHash("sha256").update(JSON.stringify(fields)).digest("hex");
  const start = 1800000000000;
  const now = () => start;
  const cutoff = new Date(start - 5000).toISOString();
  const c = { name: "CLA_RECOVERY_CUTOFF", value: cutoff, updated_at: cutoff };
  const w = {
    name: "CLA_APPROVAL_WINDOW",
    value: approvalValue(oid, start),
    updated_at: new Date(start).toISOString(),
  };
  const operator = approvalWindow({
    expected: oid,
    now,
    get: async () => w,
    recoveryCutoff: async () => Date.parse(cutoff),
  });
  await operator();
  const proof = {
    digest,
    signature: sign(
      null,
      approvalMessage(key, digest, operator.binding()),
      privateKey,
    ),
  };
  const f = fixture();
  const apps = {
    call: f.options.call,
    repositoryId: 77,
    treePin: hash(["kubecmdr/cla-custodian/v1", 77, oid, keyId, pin]),
    cutoffPin: hash(["kubecmdr/cla-live-cutoff/v1", cutoff, cutoff]),
    variable: async (name) => (name === w.name ? w : c),
  };
  const bind = () => bindApproval(apps, now, key, proof);
  const reader = await bind();
  assert.equal(await reader.currentDigest(key), digest);
  await assert.rejects(reader.currentDigest("e".repeat(64)));
  c.updated_at = new Date(start).toISOString();
  await assert.rejects(reader.currentDigest(key));
  await assert.rejects(bind());
  c.updated_at = cutoff;
  await assert.rejects(reader.currentDigest(key));
  const fresh = await bind();
  w.value = "suspended";
  await assert.rejects(fresh.currentDigest(key));
  w.value = approvalValue(oid, start);
  await assert.rejects(bind());
});

test("protected reader refuses a replay, a different workflow, approval or main", async () => {
  const { requireDeployment } = await import("./cla-approval-job.mjs");
  const path = ".github/workflows/cla-approval.yml";
  const env = {
    GITHUB_RUN_ID: "38",
    GITHUB_REPOSITORY_ID: "1493706001",
    GITHUB_ACTOR_ID: "152498",
    GITHUB_SHA: oid,
    GITHUB_WORKFLOW_SHA: oid,
    GITHUB_WORKFLOW_REF: "dadasco/kubecmdr/" + path + "@refs/heads/main",
    GITHUB_JOB: "verify",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_RUN_ATTEMPT: "1",
    CLA_MODE: "suspended",
  };
  const repo = { id: 1493706001 };
  const run = {
    id: 38,
    repository: repo,
    head_repository: repo,
    actor: { id: 152498 },
    path,
    status: "in_progress",
    head_sha: oid,
    head_branch: "main",
    event: "workflow_dispatch",
    run_attempt: 1,
    display_title: "Private CLA verification (suspended)",
  };
  const reviews = [
    {
      state: "approved",
      user: { id: 152498 },
      environments: [{ id: 31202630341, name: "cla-reader" }],
    },
  ];
  const main = { protected: true, commit: { sha: oid } };
  const read = ({ env, run, reviews, main }) =>
    requireDeployment(
      env,
      async (p) =>
        ({
          "/repos/dadasco/kubecmdr/actions/runs/38": run,
          "/repos/dadasco/kubecmdr/actions/runs/38/approvals": reviews,
          "/repos/dadasco/kubecmdr/branches/main": main,
        })[p],
    );
  const data = { env, run, reviews, main };
  await read(data);
  for (const mutate of [
    (d) => d.run.run_attempt++,
    (d) => (d.run.path = "untrusted.yml"),
    (d) => (d.env.CLA_MODE = "verify"),
    (d) => (d.env.GITHUB_WORKFLOW_SHA = "b".repeat(40)),
    (d) => (d.main.protected = false),
    (d) => (d.main.commit.sha = "a".repeat(40)),
    (d) => d.reviews[0].user.id++,
    (d) => d.reviews[0].environments[0].id++,
    (d) => d.reviews.push(reviews[0]),
    (d) => (d.reviews[0].state = "rejected"),
  ]) {
    const copy = structuredClone(data);
    mutate(copy);
    await assert.rejects(read(copy));
  }
});

test("protected proof cannot move to another run or integration or use a legacy signature", async () => {
  const { privateInput } = await import("./cla-approval-job.mjs");
  const source = {
    repoId: 1493706001,
    sourceRepoId: 10,
    prNumber: 1,
    headSha: "a".repeat(40),
    baseSha: oid,
  };
  const target = {
    ...source,
    sourceRepoId: 1493706001,
    prNumber: 2,
    headSha: "b".repeat(40),
  };
  const run = "38";
  const f = fixture();
  f.options.deployment = { run, target };
  await assert.rejects(f.read());
  const signature = sign(
    null,
    approvalMessage(key, digest, windowId, { run, target }),
    privateKey,
  ).toString("base64url");
  const envelope = { source, target, run, digest, signature };
  const input = (data) =>
    privateInput({
      GITHUB_RUN_ID: run,
      GITHUB_SHA: oid,
      CLA_PRIVATE_PROOF: Buffer.from(JSON.stringify(data)).toString(
        "base64url",
      ),
    });
  const snapshot = input(envelope);
  f.options.readProof = async () => snapshot.proof;
  assert.equal(await f.read(), digest);
  f.options.deployment = { run: "39", target };
  await assert.rejects(f.read());
  f.options.deployment = { run, target: { ...target, prNumber: 3 } };
  await assert.rejects(f.read());
  for (const override of [
    { run: "39" },
    { signature: "fake" },
    { extra: "untrusted" },
    { target: source },
    { source: target },
    { source: { ...source, baseSha: "f".repeat(40) } },
  ])
    assert.throws(() => input({ ...envelope, ...override }));
});
