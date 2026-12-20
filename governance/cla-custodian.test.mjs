import { approvalWindow, approvalValue } from "./cla-window.mjs";
import { unlockCustodian } from "./cla-local-signer.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { withStorage } from "./cla-storage.mjs";
import { githubApprovals, approvalMessage } from "./cla-approvals.mjs";
import { custodianSource } from "./cla-custodian.mjs";

const target = {
  repoId: 1493706001,
  sourceRepoId: 20,
  prNumber: 8,
  baseSha: "a".repeat(40),
  headSha: "b".repeat(40),
};
const policy = { revision: "c".repeat(64), privacy: "d".repeat(64) };
const now = 1800000000000;
const digest = (b) => createHash("sha256").update(b).digest("hex");
function fixture() {
  const row = {
    ...target,
    id: 42,
    organizationId: null,
    revision: policy.revision,
    authorized: true,
    disputed: false,
    revoked: false,
    acceptedAt: now - 50,
    expiresAt: now + 1000,
    commentId: 142,
    acceptancePR: 8,
    pendingAtAcceptance: true,
  };
  const snapshot = {
    ...target,
    open: true,
    complete: true,
    createdAt: now - 100,
    validUntil: now + 1000,
    people: [{ id: 42, organizationId: null }],
    decisions: [row],
  };
  const record = { domain: "kubecmdr/cla-decisions/v1", ...policy, snapshot };
  const bytes = () => Buffer.from(JSON.stringify(record));
  const deps = {
    policy,
    now: () => now,
    readObject: async () => bytes(),
    currentDigest: async () => digest(bytes()),
  };
  return {
    record,
    snapshot,
    row,
    bytes,
    deps,
    read: () => custodianSource(deps)(target),
  };
}
test("R2 decision lookup uses a private revision key and read-only credentials", async () => {
  const f = fixture();
  const env = {
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "example",
    R2_SECRET_ACCESS_KEY: "example-secret",
    CLA_COVERAGE_SIGNING_KEY: "never-forward",
  };
  let calls = 0;
  const run = async (cmd, args, options) => {
    calls++;
    assert.equal(cmd, "aws");
    assert.equal(options.env.CLA_COVERAGE_SIGNING_KEY, undefined);
    if (calls % 3 !== 2) {
      assert.match(
        args[args.indexOf("--key") + 1],
        /^v1\/withdrawn\/[a-f0-9]{64}$/,
      );
      assert.equal(args[args.indexOf("--range") + 1], "bytes=0-0");
      throw missing();
    }
    assert.equal(args[1], "get-object");
    assert.match(
      args[args.indexOf("--key") + 1],
      /^v1\/decisions\/[a-f0-9]{64}$/,
    );
    assert.equal(args[args.indexOf("--range") + 1], "bytes=0-262144");
    assert.equal(options.env.CLA_COVERAGE_SIGNING_KEY, undefined);
    await writeFile(args.at(-1), f.bytes());
  };
  await withStorage(
    "reader",
    env,
    async (store, readObject) => {
      assert.deepEqual(Object.keys(store), ["lookup"]);
      const read = custodianSource({ ...f.deps, readObject });
      assert.deepEqual(await read(target), f.snapshot);
      assert.deepEqual(await read(target), f.snapshot);
    },
    run,
  );
  assert.equal(calls, 6);
});
for (const [name, alter] of Object.entries({
  digest: (f) => (f.deps.currentDigest = async () => "0".repeat(64)),
  withdrawn: (f) => (f.deps.currentDigest = async () => null),
  superseded: (f) => {
    let i = 0;
    f.deps.currentDigest = async () =>
      ++i === 1 ? digest(f.bytes()) : "1".repeat(64);
  },
  outage: (f) =>
    (f.deps.readObject = async () => {
      throw Error("private diagnostic");
    }),
  corrupt: (f) => (f.deps.readObject = async () => Buffer.from("invalid")),
  size: (f) => (f.deps.readObject = async () => Buffer.alloc(262145)),
  stale: (f) => (f.snapshot.headSha = "f".repeat(40)),
  privacy: (f) => (f.record.privacy = "e".repeat(64)),
  terms: (f) => (f.record.revision = "e".repeat(64)),
  domain: (f) => (f.record.domain = "other"),
  expired: (f) => (f.snapshot.validUntil = now),
  closed: (f) => (f.snapshot.open = false),
  incomplete: (f) => (f.snapshot.complete = false),
  duplicate: (f) => f.snapshot.people.push(f.snapshot.people[0]),
  extra: (f) => (f.row.notes = "private diagnostic"),
  revoked: (f) => (f.row.revoked = true),
  disputed: (f) => (f.row.disputed = true),
  missingGrant: (f) =>
    (f.row.organizationId = f.snapshot.people[0].organizationId = 12),
}))
  test("reject " + name + " without exposing private data", async () => {
    const f = fixture();
    alter(f);
    await assert.rejects(f.read(), {
      message: "Private CLA decision unavailable",
    });
  });

test("do not read R2 without an independent current approval", async () => {
  const f = fixture();
  let reads = 0;
  f.deps.currentDigest = async () => null;
  f.deps.readObject = async () => {
    reads++;
    return f.bytes();
  };
  await assert.rejects(f.read());
  assert.equal(reads, 0);
});
test("reject a decision expiring while checking the second digest", async () => {
  const f = fixture();
  let reads = 0;
  f.row.expiresAt = now + 5;
  f.deps.now = () => (reads++ === 0 ? now : now + 5);
  await assert.rejects(f.read(), {
    message: "Private CLA decision unavailable",
  });
});
test("even an approved digest cannot authorize ambiguous duplicate keys", async () => {
  const f = fixture();
  const body = Buffer.from(
    f.bytes().toString().replace('"open":true', '"open":false,"open":true'),
  );
  f.deps.currentDigest = async () => digest(body);
  f.deps.readObject = async () => body;
  await assert.rejects(f.read());
});
test("read-only storage refuses arbitrary paths and excess bytes", async () => {
  const env = {
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "example",
    R2_SECRET_ACCESS_KEY: "example-secret",
  };
  let calls = 0;
  await withStorage(
    "reader",
    env,
    async (_, read) => {
      await assert.rejects(read("../other"));
      assert.equal(calls, 0);
      await assert.rejects(read("f".repeat(64)));
      assert.equal(calls, 2);
    },
    async (_, args) => {
      calls++;
      if (args.includes("v1/withdrawn/" + "f".repeat(64))) throw missing();
      await writeFile(args.at(-1), Buffer.alloc(262145));
    },
  );
});

test("a withdrawn approval blocks the old R2 record even after a branch rollback", async () => {
  const context = signing();
  const { f, options, unlock, pin: publicPin, expected: approved } = context;
  const proof = await unlock()(target, options);
  const keyId = "1234567890ABCDEF";
  const withdrawn = "e".repeat(40);
  let pin = approved;
  let tip = approved;
  let reads = 0;
  const text = publicPin + "\n";
  const windowId = options.currentCommit.binding();
  const readObject = f.deps.readObject;
  f.deps.readObject = async (key) => {
    reads++;
    return readObject(key);
  };
  f.deps.currentDigest = githubApprovals({
    repositoryId: 77,
    keyId,
    pin: publicPin,
    currentCommit: Object.assign(async () => pin, { binding: () => windowId }),
    readProof: async (key) => {
      const lookup = digest(
        JSON.stringify({
          domain: "kubecmdr/cla-decisions/v1",
          repoId: target.repoId,
          sourceRepoId: target.sourceRepoId,
          prNumber: target.prNumber,
          headSha: target.headSha,
          baseSha: target.baseSha,
          ...policy,
        }),
      );
      assert.equal(key, lookup);
      assert.equal(proof.digest, digest(f.bytes()));
      return proof;
    },
    call: async (path, method, { variables }) => {
      assert.equal(variables.path, "custodian.pub");
      const file =
        tip === approved
          ? {
              mode: 33188,
              type: "blob",
              object: {
                __typename: "Blob",
                byteSize: 61,
                isTruncated: false,
                isBinary: false,
                text,
              },
            }
          : null;
      const commit = {
        __typename: "Commit",
        oid: tip,
        tree: { entries: [{ name: "custodian.pub" }] },
        author: { user: { databaseId: 152498 } },
        signature: {
          __typename: "GpgSignature",
          state: "VALID",
          isValid: true,
          keyId,
          signer: { databaseId: 152498 },
        },
        file,
      };
      return {
        data: {
          repository: {
            databaseId: 77,
            owner: { __typename: "Organization", databaseId: 206176390 },
            name: "kubecmdr-cla-approvals",
            visibility: "PRIVATE",
            isArchived: false,
            isFork: false,
            isDisabled: false,
            defaultBranchRef: { name: "main", target: commit },
          },
        },
      };
    },
  });
  assert.deepEqual(await f.read(), f.snapshot);
  pin = null;
  await assert.rejects(f.read());
  tip = pin = withdrawn;
  await assert.rejects(f.read());
  tip = approved;
  await assert.rejects(f.read());
  assert.equal(reads, 1);
});

function missing() {
  return {
    code: 254,
    stderr: JSON.stringify(
      { Code: "NoSuchKey", Message: "The specified key does not exist." },
      null,
      4,
    ),
  };
}
for (const mode of ["clear", "blocked", "during", "denied", "ambiguous"]) {
  test(
    "check the private decision block before and after each R2 read: " + mode,
    async () => {
      const key = "2".repeat(64),
        calls = [];
      const read = () =>
        withStorage(
          "reader",
          {
            R2_ACCOUNT_ID: "a".repeat(32),
            R2_ACCESS_KEY_ID: "example",
            R2_SECRET_ACCESS_KEY: "example-secret",
          },
          (_, get) => get(key),
          async (_, args) => {
            assert.equal(args[1], "get-object");
            const path = args[args.indexOf("--key") + 1];
            calls.push(path);
            if (path === "v1/withdrawn/" + key) {
              if (mode === "denied") throw Error("private diagnostic");
              if (mode === "ambiguous") throw { ...missing(), code: 1 };
              if (
                mode === "blocked" ||
                (mode === "during" && calls.length === 3)
              )
                return writeFile(args.at(-1), "{}");
              throw missing();
            }
            assert.equal(path, "v1/decisions/" + key);
            await writeFile(args.at(-1), "{}");
          },
        );
      if (mode === "clear") assert.equal((await read()).toString(), "{}");
      else await assert.rejects(read, { message: "CLA storage unavailable" });
      assert.equal(calls.length, ["clear", "during"].includes(mode) ? 3 : 1);
    },
  );
}

function signing() {
  const f = fixture();
  const pair = generateKeyPairSync("ed25519");
  const pin = pair.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const pass = Buffer.from("synthetic disposable key");
  const pem = pair.privateKey.export({
    format: "pem",
    type: "pkcs8",
    cipher: "aes-256-cbc",
    passphrase: pass,
  });
  const unlock = () =>
    unlockCustodian(Buffer.from(pem), Buffer.from(pass), pin);
  const expected = "a".repeat(40);
  const state = {
    floor: now - 5,
    time: now,
    active: true,
    value: approvalValue(expected, now),
  };
  const window = () =>
    approvalWindow({
      expected,
      now: () => state.time,
      recoveryCutoff: async () => state.floor,
      get: async () => ({
        name: "CLA_APPROVAL_WINDOW",
        updated_at: new Date(state.time).toISOString(),
        value: state.value,
      }),
    });
  const checks = [];
  const options = {
    policy,
    now: () => state.time,
    currentCommit: window(),
    reviewed: f.bytes(),
    currentDigest: async (key) => {
      state.lookup = key;
      return state.active ? digest(f.bytes()) : null;
    },
    confirm: async ({ kind, binding, account }) => {
      checks.push([kind, account]);
      return {
        kind,
        binding,
        record: structuredClone(kind === "company" ? f.row.grant : f.row),
      };
    },
  };
  return {
    f,
    options,
    checks,
    state,
    unlock,
    pair,
    pin,
    pem,
    pass,
    expected,
    window,
  };
}
const unavailable = { message: "CLA custodian signing unavailable" };
test("unlock only a matching encrypted key and consume the passphrase even on failure", () => {
  const { pem, pass, pin, pair } = signing();
  for (const [input, secret, pub] of [
    [pem, Buffer.from("wrong"), pin],
    [pem, Buffer.from(pass), "bad"],
    [
      pair.privateKey.export({ format: "pem", type: "pkcs8" }),
      Buffer.from(pass),
      pin,
    ],
  ]) {
    assert.throws(
      () => unlockCustodian(Buffer.from(input), secret, pub),
      unavailable,
    );
    assert.ok(secret.every((v) => v === 0));
  }
  unlockCustodian(Buffer.from(pem), pass, pin);
  assert.ok(pass.every((v) => v === 0));
});
test("restored bytes cannot reuse earlier decisions or an earlier approval window", async () => {
  const { state, options, unlock, pair, checks, expected, window } = signing();
  const once = unlock();
  const old = await once(target, options);
  await assert.rejects(once(target, options), unavailable);
  state.floor = now + 1;
  state.time = now + 2;
  options.currentCommit = window();
  await assert.rejects(unlock()(target, options), unavailable);
  state.value = approvalValue(expected, state.time);
  options.currentCommit = window();
  const renewed = await unlock()(target, options);
  const message = approvalMessage(
    state.lookup,
    renewed.digest,
    options.currentCommit.binding(),
  );
  assert(!verify(null, message, pair.publicKey, old.signature));
  assert(verify(null, message, pair.publicKey, renewed.signature));
  assert.deepEqual(checks, [
    ["individual", 42],
    ["individual", 42],
  ]);
});
test("company authority requires separate confirmation for this exact grant", async () => {
  const { f, options, unlock, checks } = signing();
  f.row.organizationId = f.snapshot.people[0].organizationId = 27;
  const { commentId, acceptancePR, pendingAtAcceptance, ...grant } = f.row;
  f.row.grant = { ...grant, authorityVerified: true, representativeId: 56 };
  options.reviewed = f.bytes();
  await unlock()(target, options);
  assert.deepEqual(checks, [
    ["individual", 42],
    ["company", 42],
  ]);
  const confirm = options.confirm;
  options.confirm = async (q) => {
    const result = await confirm(q);
    if (q.kind === "company") result.record.representativeId++;
    return result;
  };
  await assert.rejects(unlock()(target, options), unavailable);
});
for (const [label, change] of Object.entries({
  outage: () => {
    throw Error("private diagnostic");
  },
  withdrawal: ({ state }) => {
    state.active = false;
  },
  restore: ({ state }) => {
    state.floor = now;
  },
  expired: ({ state }) => {
    state.time += 1000;
  },
  suspension: ({ state }) => {
    state.value = "suspended";
  },
  stale: (_, proof) => {
    proof.binding = "0".repeat(64);
  },
  disputed: (_, proof) => {
    proof.record.disputed = true;
  },
})) {
  test("discard a custodian signature on " + label, async () => {
    const context = signing();
    const { options, unlock } = context;
    const confirm = options.confirm;
    options.confirm = async (q) => {
      const proof = await confirm(q);
      change(context, proof);
      return proof;
    };
    await assert.rejects(unlock()(target, options), unavailable);
  });
}

test("a restored encrypted signer and replayed window cannot reuse proof after a rewrite or a different cutoff", async () => {
  const { options, unlock, pem, pass, pin, state, window, pair, checks } =
    signing();
  const original = await unlock()(target, options);
  const backup = Buffer.from(pem);
  const verifyProof = async (proof) => {
    options.currentCommit = window();
    await options.currentCommit();
    return verify(
      null,
      approvalMessage(
        state.lookup,
        proof.digest,
        options.currentCommit.binding(),
      ),
      pair.publicKey,
      proof.signature,
    );
  };
  assert(await verifyProof(original));
  state.floor--;
  assert.equal(await verifyProof(original), false);
  state.floor++;
  state.time += 100;
  assert.equal(await verifyProof(original), false);
  state.floor = state.time;
  state.time++;
  options.currentCommit = window();
  await assert.rejects(
    unlockCustodian(backup, Buffer.from(pass), pin)(target, options),
    unavailable,
  );
  state.value = approvalValue("a".repeat(40), state.time);
  options.currentCommit = window();
  const restored = await unlockCustodian(
    backup,
    Buffer.from(pass),
    pin,
  )(target, options);
  assert(await verifyProof(restored));
  assert.equal(await verifyProof(original), false);
  assert.equal(checks.length, 2);
});

test("encrypted local signer produces a scoped private reader input", async () => {
  const { preparePrivateInput } = await import("./cla-local-signer.mjs");
  const { privateInput } = await import("./cla-approval-job.mjs");
  const { state, options, unlock, pair } = signing();
  const run = "38";
  const integration = {
    ...target,
    prNumber: 9,
    sourceRepoId: target.repoId,
    headSha: "e".repeat(40),
  };
  const job = { run, target: integration };
  const raw = await preparePrivateInput(unlock(), target, options, job);
  const input = privateInput({
    GITHUB_SHA: target.baseSha,
    GITHUB_RUN_ID: run,
    CLA_PRIVATE_PROOF: raw,
  });
  assert.deepEqual(input.source, target);
  assert.deepEqual(input.target, integration);
  const message = approvalMessage(
    state.lookup,
    input.proof.digest,
    options.currentCommit.binding(),
    job,
  );
  assert(verify(null, message, pair.publicKey, input.proof.signature));
});
