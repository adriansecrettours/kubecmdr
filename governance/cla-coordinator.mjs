import { readerEndpoint, writerEndpoint } from "./cla-private-link.mjs";
import { relay, replyWorker } from "./cla-relay.mjs";
import {
  createHash,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { approved } from "./cla-activation.mjs";
import { coveragePin } from "./cla-signing.mjs";
import {
  reviewBinding,
  integrationProvenance,
  snapshot,
} from "./cla-integration.mjs";
import { integrationDecision, slot } from "./cla-order.mjs";
import { authorityState, verifySignature } from "./cla-rule-proof.mjs";
import { verifyExternalRules } from "./cla-external-proof.mjs";
import { mergeWithApp } from "./cla-merge-access.mjs";
import { id, revision } from "./github.mjs";
import { laptopEvidence } from "./laptop.mjs";
import { liveParity } from "./parity-proof.mjs";
import { connectorEvidence } from "./connector.mjs";
import { desiredRules } from "./rules.mjs";

const authority = 30037113;
const policy = 6214250;
function check(ok) {
  if (!ok) throw Error("External merge evidence unavailable");
}

// The policy installation supplies both clients. Never accept a job ID
// selected in a PR, or infer isolation from a successful check name.
export async function buildEvidence(api, target, signedGuest) {
  const scope = revision(target);
  const [guest, parity, native, checks, threads] = await Promise.all([
    signedGuest ?? laptopEvidence(api.laptop, scope, true),
    liveParity(api, scope),
    connectorEvidence(api, scope),
    api("commits/" + scope.headSha + "/check-runs?filter=all&per_page=100"),
    api.threads(scope.prNumber),
  ]);
  check(
    threads.headRefOid === scope.headSha &&
      threads.baseRefOid === scope.baseSha &&
      threads.reviewThreads.totalCount === threads.reviewThreads.nodes.length &&
      threads.reviewThreads.nodes.every((t) => t.isResolved === true),
  );
  return { guest, native, checks: checkedRows(scope, checks, parity) };
}

export function checkedRows(target, list, parity) {
  const scope = revision(target);
  const required = desiredRules(policy, 6214253).main.rules.find(
    (r) => r.type === "required_status_checks",
  ).parameters.required_status_checks;
  check(
    list.total_count === 6 &&
      list.check_runs.length === 6 &&
      new Set(list.check_runs.map((c) => c.id)).size === 6 &&
      required.length === 6,
  );
  return required.map(({ context: name, integration_id: issuer }) => {
    const row = list.check_runs.find((c) => c.name === name);
    check(
      id(row?.id) &&
        row.app.id === issuer &&
        row.head_sha === scope.headSha &&
        row.status === "completed" &&
        row.conclusion === "success",
    );
    if (issuer === policy)
      check(isDeepStrictEqual(JSON.parse(row.external_id), scope));
    else check(issuer === 15368 && parity.jobs.includes(row.id));
    return {
      ...scope,
      name,
      issuer,
      id: row.id,
      verified: true,
      conclusion: "success",
    };
  });
}

// The reader signs a commitment only. No raw comments, company grants,
// participant IDs, storage credentials or approval proofs go to the App.
function message(run, decision, data, control, now, challenge) {
  const { source, target, contributors } = integrationProvenance(data, now);
  const { binding, tip, expiresAt } = control;
  check(
    id(Number(run)) &&
      String(Number(run)) === run &&
      typeof run === "string" &&
      id(now) &&
      id(expiresAt) &&
      expiresAt > now &&
      expiresAt - now <= 60000 &&
      decision ===
        integrationDecision({
          source,
          scope: target,
          agreement: approved.revision,
          binding,
          tip,
        }),
  );
  const commitment = control.commitment ?? buildCommitment(control);
  check(typeof commitment === "string" && /^[a-f0-9]{64}$/.test(commitment));
  check(typeof challenge === "string" && /^[0-9a-f]{64}$/.test(challenge));
  const evidence = JSON.stringify([
    challenge,
    run,
    decision,
    approved.privacy,
    expiresAt,
    data.sourceTree,
    data.sourceAuthor,
    reviewBinding(data.approval),
    contributors,
    commitment,
  ]);
  return Buffer.from(
    "kubecmdr/cla/external-merge/v1/" +
      createHash("sha256").update(evidence).digest("hex"),
  );
}

export function signControl(key, ...args) {
  check(key.asymmetricKeyType === "ed25519");
  return sign(null, message(...args), key);
}
export function verifyControl(key, signature, ...args) {
  check(
    key.asymmetricKeyType === "ed25519" &&
      Buffer.isBuffer(signature) &&
      signature.length === 64 &&
      verify(null, message(...args), key, signature),
  );
}

// The administrator must provide a complete authenticated ruleset view.
// An omitted bypass list is not evidence that no bypass exists.
export async function readRules(api) {
  const phase = await authorityState(api, true);
  check(phase !== "staged");
  const [main, update] = await Promise.all([
    api("rulesets/29527607"),
    api("rulesets/" + authority),
  ]);
  check(
    Array.isArray(main.bypass_actors) &&
      Array.isArray(update.bypass_actors) &&
      phase === (await authorityState(api, true)),
  );
  return { main, authority: update };
}

export async function readAudit(api, target, sha) {
  const rev = revision(target);
  check(typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha));
  const [pr, head, commit, main, rows] = await Promise.all([
    api("pulls/" + rev.prNumber),
    api("commits/" + rev.headSha),
    api("commits/" + sha),
    api("commits/main"),
    api("rulesets/rule-suites?ref=refs%2Fheads%2Fmain&per_page=100"),
  ]);
  const matching = rows.filter(
    (r) => r.before_sha === rev.baseSha && r.result !== "fail",
  );
  check(
    matching.length === 1 &&
      matching[0].after_sha === sha &&
      id(matching[0].id),
  );
  const suite = await api("rulesets/rule-suites/" + matching[0].id);
  check(suite.id === matching[0].id && main.sha === sha && commit.sha === sha);
  return { pr, head, commit, branch: main.sha, suite };
}

// Called only inside the protected reader. The detached custodian proof has
// already authenticated the run, source, integration and current window.
// No proof is released until the reader installations have been revoked.
export async function readerResponse(
  io,
  signer,
  { run, challenge, control },
  window,
) {
  const { bound, original, prior, agreement, last } = await snapshot(io);
  const { source, target: scope } = bound;
  const { binding, tip, expiresAt } = control;
  check(
    agreement === approved.revision &&
      tip === window.tip &&
      binding === window.binding &&
      expiresAt <= window.deadline &&
      expiresAt <= original.approval.expiresAt &&
      prior.every(
        (r) =>
          expiresAt <= r.expiresAt &&
          (!r.grant || expiresAt <= r.grant.expiresAt),
      ),
  );
  const decision = integrationDecision({
    source,
    scope,
    agreement,
    binding,
    tip,
  });
  return signControl(signer, run, decision, original, control, last, challenge);
}

// The App supplies its own public observations, deadline and fresh nonce.
// A delayed answer to the first challenge cannot satisfy the final read.
export async function attestSnapshot(io, control, initial) {
  const { run, decision } = io.attestation;
  check(
    !initial.relay &&
      initial.binding === control.binding &&
      !Object.hasOwn(control, "commitment"),
  );
  const link = relay(
    io.store,
    {
      run,
      binding: control.binding,
      expiresAt: control.expiresAt,
      commitment: buildCommitment(control),
    },
    io.provider.now,
  );
  let current = initial,
    round = 0;
  const key = createPublicKey({
    key: Buffer.from(coveragePin, "base64"),
    format: "der",
    type: "spki",
  });
  const now = io.provider.now;
  const original = structuredClone(await io.read());
  const bound = integrationProvenance(original, now());
  let last = now();
  async function refresh() {
    const challenge = randomBytes(32).toString("hex");
    current = await link.ask(current, ++round, challenge, io.respond);
    const signature = Buffer.from(current.relay.answer, "base64url");
    const end = now();
    check(end >= last);
    verifyControl(
      key,
      signature,
      run,
      decision,
      original,
      control,
      end,
      challenge,
    );
    last = end;
    return current;
  }
  await refresh();
  return {
    bound,
    original,
    agreement: approved.revision,
    last,
    deadline: control.expiresAt,
    refresh,
  };
}

// A protected broker supplies separate, authenticated read capabilities.
// Nothing in this interface is decoded from PR text or a workflow artifact.
export async function coordinate(
  env,
  { source, target, tip, binding, expiresAt },
  services,
) {
  const run = env.GITHUB_RUN_ID;
  check(
    env.GITHUB_JOB === "merge" &&
      env.CLA_EXTERNAL_ENABLED === "true" &&
      env.CLA_COLLECTION_ENABLED === "true" &&
      !env.CLA_PRIVATE_PROOF &&
      !env.CLA_COVERAGE_SIGNING_KEY &&
      !env.POLICY_PRIVATE_KEY,
  );
  const scope = revision(target);
  const decision = integrationDecision({
    source,
    scope,
    agreement: approved.revision,
    tip,
    binding,
  });
  const { liveSource } = await import("./cla-live-source.mjs");
  await inspectExternalDeployment(services.admin, env, source, scope);
  const read = liveSource(services.call, source, scope);
  const first = await read();
  const control = async () => {
    await inspectExternalDeployment(services.admin, env, source, scope);
    const build = await buildEvidence(
      services.policy,
      scope,
      services.proof.guest,
    );
    if (first.approval.native)
      check(isDeepStrictEqual(first.approval.native, build.native));
    const pr = await services.admin("pulls/" + scope.prNumber);
    check(
      pr.mergeable === true &&
        pr.head.sha === scope.headSha &&
        pr.base.sha === scope.baseSha &&
        pr.head.ref === first.targetBranch &&
        id(expiresAt) &&
        expiresAt > Date.now() &&
        expiresAt - Date.now() <= 60000,
    );
    return { ...build, binding, tip, expiresAt };
  };
  const expected = await control();
  const { issued, signature } = services.proof;
  const keys = await services.call("/users/astachowiak/gpg_keys");
  const rules = () =>
    verifyExternalRules(
      services.admin,
      { run, data: first, guest: expected.guest, issued },
      (message) => verifySignature(message, signature, keys),
    );

  await rules();
  check(isDeepStrictEqual(first, await read()));
  const io = {
    read,
    provider: { agreement: approved.revision, now: Date.now },
    attestation: { run, decision },
    rules,
    async control() {
      const fresh = await control();
      check(isDeepStrictEqual(fresh, expected));
      return fresh;
    },
    audit(number, sha) {
      check(number === scope.prNumber);
      return readAudit(services.admin, scope, sha);
    },
  };
  check(typeof services.exchange === "function");
  const { openSession } = await import("./cla-order-session.mjs");
  const { withStorage } = await import("./cla-storage.mjs");
  const session = openSession(env, decision);
  const options = {
    run,
    binding,
    expiresAt,
    commitment: buildCommitment(expected),
  };
  return withStorage("reply", session, (store) => {
    const respond = replyWorker(
      store,
      options,
      writerEndpoint(options, services.exchange),
    );
    return mergeWithApp(
      { ...io, respond },
      { ...env, CLA_EXPECTED_DECISION: decision },
      authority,
    );
  });
}

function buildCommitment({ native, checks, guest }) {
  check(
    typeof native.digest === "string" && /^[a-f0-9]{64}$/.test(native.digest),
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        native.digest,
        checks.map((c) => [c.name, c.id, c.issuer]),
        guest.map((j) => [j.name, j.runId, j.jobId, j.controller]),
      ]),
    )
    .digest("hex");
}

export function checkExternalRun(r, branch, run, source, target, status) {
  check(
    id(Number(run)) &&
      String(Number(run)) === run &&
      source.baseSha === target.baseSha &&
      ["waiting", "in_progress"].includes(status),
  );
  check(
    r.id === Number(run) &&
      r.repository.id === 1493706001 &&
      r.head_repository.id === 1493706001 &&
      r.head_sha === target.baseSha &&
      r.head_branch === "main" &&
      r.event === "workflow_dispatch" &&
      r.actor.id === 152498 &&
      r.triggering_actor.id === 152498 &&
      r.run_attempt === 1 &&
      r.path === ".github/workflows/cla-coordinate.yml" &&
      r.status === status &&
      r.display_title ===
        "External PR #" +
          source.prNumber +
          " at " +
          source.headSha +
          " via #" +
          target.prNumber +
          " at " +
          target.headSha &&
      branch.protected === true &&
      branch.commit.sha === target.baseSha,
  );
}

// Do not infer deployment approval from the actor or a successful job.
export async function inspectExternalDeployment(api, env, source, target) {
  const name = ".github/workflows/cla-coordinate.yml";
  const run = env.GITHUB_RUN_ID;
  check(
    id(Number(run)) &&
      String(Number(run)) === run &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/" + name + "@refs/heads/main" &&
      env.GITHUB_SHA === target.baseSha &&
      source.baseSha === target.baseSha &&
      env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      ["reader", "merge", "intake"].includes(env.GITHUB_JOB) &&
      env.CLA_COLLECTION_ENABLED === "true" &&
      env.CLA_EXTERNAL_ENABLED === "true",
  );
  const path = "actions/runs/" + run;
  const [r, reviews, branch] = await Promise.all([
    api(path),
    api(path + "/approvals"),
    api("branches/main"),
  ]);
  checkExternalRun(r, branch, run, source, target, "in_progress");
  const required = new Map([
    ["cla-reader", 31202630341],
    ["cla-intake", 31202628643],
    ["cla-merge", 31386322351],
  ]);
  check(Array.isArray(reviews));
  for (const review of reviews) {
    check(
      review.user.id === 152498 &&
        review.state === "approved" &&
        review.environments.length > 0,
    );
    for (const e of review.environments)
      check(
        id(e.id) && required.get(e.name) === e.id && required.delete(e.name),
      );
  }
  check(required.size === 0);
}

// The protected transport supplies the independently bound run, build digest
// and order session. Never pass the reader an R2 writer or an App token.
export async function serveReplies(session, options, exchange, run) {
  const { withStorage } = await import("./cla-storage.mjs");
  check(
    Object.keys(session).sort().join() === "CLA_ORDER_SESSION,R2_ACCOUNT_ID",
  );
  await withStorage(
    "reply",
    session,
    async (store) => {
      const respond = replyWorker(
        store,
        options,
        writerEndpoint(options, exchange),
      );
      await respond();
      await respond();
    },
    run,
  );
}

// Build once for the lifetime of the approved reader job. The transport
// cannot supply a row, choose a record key or obtain the signing function.
export function privateReaderChannel(env, call, options) {
  check(
    env.GITHUB_JOB === "reader" &&
      env.GITHUB_RUN_ID === options.run &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.CLA_EXTERNAL_ENABLED === "true" &&
      env.CLA_COLLECTION_ENABLED === "true" &&
      !env.CLA_MERGE_APP_KEY &&
      !env.CLA_HANDOFF_KEY &&
      !env.CLA_ORDER_SESSION &&
      !env.CLA_SEALED_SESSION &&
      !env.POLICY_PRIVATE_KEY,
  );
  const read = async () => {
    const { privateInput } = await import("./cla-approval-job.mjs");
    const { source, target } = privateInput(env);
    await inspectExternalDeployment(
      (path) => call("/repos/dadasco/kubecmdr/" + path),
      env,
      source,
      target,
    );
    const { withStorage } = await import("./cla-storage.mjs");
    return withStorage("challenge", env, (readOrder) => readOrder());
  };
  return readerEndpoint(options, read, (row) =>
    answerChallenge(env, call, row),
  );
}

// Only a detached signature can leave the private reader. Its read-only
// storage must see this exact pending row before and after verification.
async function answerChallenge(env, call, row) {
  const pending = slot(row);
  const { privateInput } = await import("./cla-approval-job.mjs");
  const { liveSource } = await import("./cla-live-source.mjs");
  const { verifyPrivateApproval } = await import("./cla-access.mjs");
  const { source, target, proof } = privateInput(env);
  check(
    env.GITHUB_JOB === "reader" &&
      !env.CLA_MERGE_APP_KEY &&
      !env.CLA_HANDOFF_KEY &&
      !env.CLA_ORDER_SESSION &&
      !env.CLA_SEALED_SESSION &&
      !env.POLICY_PRIVATE_KEY &&
      pending.relay?.answer === null &&
      pending.relay.run === env.GITHUB_RUN_ID,
  );
  const read = liveSource(call, source, target);
  const checkJob = () =>
    inspectExternalDeployment(
      (path) => call("/repos/dadasco/kubecmdr/" + path),
      env,
      source,
      target,
    );
  await checkJob();
  const { run, commitment, expiresAt, challenge } = pending.relay;
  const signature = await verifyPrivateApproval(env, {
    source,
    target,
    proof,
    read,
    call,
    challenge: {
      run,
      challenge,
      pending,
      control: { binding: pending.binding, commitment, expiresAt },
    },
  });
  await checkJob();
  check(Date.now() < expiresAt);
  return signature;
}
