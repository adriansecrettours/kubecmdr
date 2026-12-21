import test from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
  withdrawalMessage,
  withdrawalTarget,
  withdrawalJob,
} from "./cla-withdrawal.mjs";
import { jobInput, orderInput, exchangeJob } from "./cla-coordinate-job.mjs";
import { openSession, sealSession } from "./cla-order-session.mjs";
const encode = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const run = "34",
  base = "a".repeat(40),
  repoId = 1493706001;
const source = {
  repoId,
  sourceRepoId: 123,
  prNumber: 1,
  headSha: "b".repeat(40),
  baseSha: base,
};
const target = {
  ...source,
  sourceRepoId: repoId,
  prNumber: 2,
  headSha: "c".repeat(40),
};
const title =
  "External PR #1 at " + source.headSha + " via #2 at " + target.headSha;
const tip = "e".repeat(40),
  binding = "d".repeat(64);
const env = {
  GITHUB_RUN_ID: run,
  GITHUB_SHA: base,
  GITHUB_ACTOR_ID: "152498",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_WORKFLOW_REF:
    "dadasco/kubecmdr/.github/workflows/cla-coordinate.yml@refs/heads/main",
  GITHUB_WORKFLOW_SHA: base,
  GITHUB_REPOSITORY_ID: String(repoId),
  GITHUB_REF: "refs/heads/main",
  SOURCE_PR: "1",
  TARGET_PR: "2",
  SOURCE_HEAD: source.headSha,
  TARGET_HEAD: target.headSha,
  CLA_COLLECTION_ENABLED: "true",
  CLA_EXTERNAL_ENABLED: "true",
  CLA_INTEGRATION_REVIEW: "true",
  R2_ACCOUNT_ID: "c".repeat(32),
};
function deployment(missing) {
  const actor = { id: 152498 },
    repo = { id: repoId };
  return async (path) => {
    if (path.endsWith("branches/main"))
      return { protected: true, commit: { sha: base } };
    if (path.endsWith("/approvals"))
      return [
        {
          state: "approved",
          user: actor,
          environments: [
            { name: "cla-reader", id: 31202630341 },
            { name: "cla-merge", id: 31386322351 },
            { name: "cla-intake", id: 31202628643 },
          ].filter((e) => e.name !== missing),
        },
      ];
    assert(path.endsWith("/actions/runs/" + run));
    return {
      actor,
      triggering_actor: actor,
      repository: repo,
      head_repository: repo,
      id: Number(run),
      path: ".github/workflows/cla-coordinate.yml",
      status: "in_progress",
      head_sha: base,
      head_branch: "main",
      event: "workflow_dispatch",
      run_attempt: 1,
      display_title: title,
    };
  };
}
function jobs() {
  const scope = {
    ...env,
    CLA_HANDOFF_KEY: "7".repeat(64),
    CLA_ORDER_CONTEXT: encode({
      run,
      source,
      target,
      tip,
      binding,
      expiresAt: Date.now() + 55000,
    }),
  };
  const r2 = {
    R2_ACCESS_KEY_ID: "a".repeat(32),
    R2_SECRET_ACCESS_KEY: "b".repeat(64),
  };
  return {
    intake: { ...scope, ...r2, GITHUB_JOB: "intake" },
    merge: {
      ...scope,
      GITHUB_JOB: "merge",
      CLA_EXTERNAL_PROOF: encode({
        issued: Date.now(),
        signature: "fixture",
        guest: [],
      }),
      CLA_MERGE_APP_KEY: "fixture",
    },
    reader: {
      ...env,
      ...r2,
      GITHUB_JOB: "reader",
      CLA_PRIVATE_PROOF: encode({
        source,
        target,
        run,
        digest: "c".repeat(64),
        signature: Buffer.alloc(64).toString("base64url"),
      }),
      CLA_WINDOW_APP_KEY: "fixture",
      CLA_WINDOW_IDS: "fixture",
      CLA_APPROVAL_APP_KEY: "fixture",
      CLA_APPROVAL_IDS: "fixture",
      CLA_COVERAGE_SIGNING_KEY: "fixture",
    },
  };
}
test("every role needs the exact deployment and isolated secrets before connecting", async () => {
  for (const job of Object.values(jobs())) {
    assert.deepEqual(jobInput(job).source, source);
    for (const name of [
      "CLA_EXTERNAL_ENABLED",
      "CLA_INTEGRATION_REVIEW",
      "CLA_COLLECTION_ENABLED",
      "SOURCE_HEAD",
      "TARGET_PR",
      "GITHUB_RUN_ID",
    ])
      assert.throws(() => jobInput({ ...job, [name]: "false" }));
    for (const name of [
      "CLA_PRIVATE_PROOF",
      "CLA_MERGE_APP_KEY",
      "R2_SECRET_ACCESS_KEY",
      "CLA_HANDOFF_KEY",
      "CLA_ORDER_CONTEXT",
      "POLICY_PRIVATE_KEY",
    ])
      assert.throws(() =>
        jobInput({ ...job, [name]: job[name] ? undefined : "misplaced" }),
      );
    for (const name of ["cla-merge", "cla-reader", "cla-intake"]) {
      let opened = false;
      await assert.rejects(
        exchangeJob(job, deployment(name), () => {
          opened = true;
        }),
      );
      assert.equal(opened, false);
    }
  }
});
test("merge receives a run and decision bound session and closes on uncertainty", async () => {
  const { intake, merge } = jobs();
  const { decision } = orderInput(intake);
  assert.throws(() => orderInput(merge, Date.now() + 61000));
  const sealed = sealSession(intake, decision);
  let calls = 0,
    closed = 0;
  const open = async (role) => {
    assert.equal(role, "merge");
    return { read: async () => sealed, close: () => closed++ };
  };
  const attempt = async (e, info, services) => {
    calls++;
    assert.equal(info.decision, decision);
    assert(openSession(e, info.decision));
    assert.throws(() => openSession(e, "a".repeat(64)));
    assert.equal(typeof services.policy.threads, "function");
    assert.equal(e.R2_SECRET_ACCESS_KEY, undefined);
    throw Error("unknown outcome");
  };
  await assert.rejects(
    exchangeJob(merge, deployment(), open, attempt),
    /unknown outcome/,
  );
  assert.equal(calls, 1);
  assert.equal(closed, 1);
});
test("private withdrawal pins the key, deployment, documents, revision and expiry", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const text = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const signer = "A".repeat(16),
    repositoryId = 91,
    issued = Date.now();
  const anchor = createHash("sha256")
    .update(
      JSON.stringify([
        "kubecmdr/cla-custodian/v1",
        repositoryId,
        tip,
        signer,
        text,
      ]),
    )
    .digest("hex");
  const data = {
    run,
    base,
    issued,
    target: source,
    repositoryId,
    tip,
    signer,
    text,
  };
  const signature = sign(null, withdrawalMessage(data), privateKey).toString(
    "base64url",
  );
  const test = (patch = {}, now = issued, pin = anchor) =>
    withdrawalTarget(
      { ...env, CLA_WITHDRAWAL: encode({ ...data, signature, ...patch }) },
      now,
      pin,
    );
  assert.deepEqual(test(), source);
  for (const patch of [
    { run: "5" },
    { base: tip },
    { issued: issued - 1 },
    { target },
    { target: { ...source, prNumber: 17 } },
    { signature: "x" },
    { tip: base },
    { extra: true },
  ])
    assert.throws(() => test(patch));
  assert.throws(() => test({}, issued - 1));
  assert.throws(() => test({}, issued + 900000));
  assert.throws(() => test({}, issued, "0".repeat(64)));
});
test("no withdrawal write on an absent approval or wrong workflow", async () => {
  const job = {
    ...env,
    GITHUB_JOB: "withdraw",
    GITHUB_WORKFLOW_REF: env.GITHUB_WORKFLOW_REF.replace(
      "coordinate",
      "withdraw",
    ),
  };
  for (const missing of ["cla-reader", "cla-intake"]) {
    let touched = false;
    const mock = deployment(missing);
    await assert.rejects(
      withdrawalJob(
        job,
        async (path) => {
          const row = await mock(path);
          if (row.path) row.path = ".github/workflows/cla-withdraw.yml";
          return row;
        },
        () => {
          touched = true;
        },
      ),
    );
    assert.equal(touched, false);
  }
});
test("local order preparation keeps the first verified deadline and rejects window drift", async () => {
  const { prepareOrderContext } = await import("./cla-external-local.mjs");
  const expiresAt = Date.now() + 45000;
  const current = Object.assign(async () => tip, {
    binding: () => binding,
    deadline: () => expiresAt,
  });
  const raw = await prepareOrderContext(run, source, target, current);
  const order = orderInput({ ...env, CLA_ORDER_CONTEXT: raw });
  assert.equal(order.expiresAt, expiresAt);
  let calls = 0;
  current.binding = () => (++calls === 1 ? binding : "c".repeat(64));
  await assert.rejects(prepareOrderContext(run, source, target, current));
});
