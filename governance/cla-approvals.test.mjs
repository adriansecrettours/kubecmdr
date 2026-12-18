import test from "node:test";
import assert from "node:assert/strict";
import { githubApprovals } from "./cla-approvals.mjs";
const key = "a".repeat(64),
  digest = "b".repeat(64),
  oid = "c".repeat(40);
const keyId = "1234567890ABCDEF";
function fixture() {
  const signature = {
    __typename: "GpgSignature",
    state: "VALID",
    isValid: true,
    keyId,
    signer: { databaseId: 152498 },
  };
  const blob = {
    __typename: "Blob",
    byteSize: 65,
    isTruncated: false,
    isBinary: false,
    text: digest + "\n",
  };
  const commit = {
    __typename: "Commit",
    oid,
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
    currentCommit: async () => oid,
    call: async (path, method, payload) => {
      reads++;
      assert.equal(path, "/graphql");
      assert.equal(method, "POST");
      assert.deepEqual(payload.variables, { path: "v1/" + key + ".sha256" });
      assert.match(payload.query, /file\(path:\s*\$path\)/);
      return response;
    },
  };
  return {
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
    f.options.currentCommit = async () => (++i === 1 ? oid : null);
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
