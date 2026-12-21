import { approved } from "./cla-activation.mjs";
import { privateInput } from "./cla-approval-job.mjs";
import {
  coordinate,
  inspectExternalDeployment,
  privateReaderChannel,
} from "./cla-coordinator.mjs";
import { integrationDecision } from "./cla-order.mjs";
import { sealSession } from "./cla-order-session.mjs";
import { identity, connect } from "./cla-socket.mjs";
import { withStorage } from "./cla-storage.mjs";
import { githubCall } from "./cla-withdrawal.mjs";
import { id, revision } from "./github.mjs";
import {
  attachReviewReads,
  requireEvidence as check,
} from "./installation.mjs";

function decode(raw) {
  check(typeof raw === "string" && raw.length <= 16384 && /^[\w-]+$/.test(raw));
  const data = JSON.parse(Buffer.from(raw, "base64url").toString());
  check(Buffer.from(JSON.stringify(data)).toString("base64url") === raw);
  return data;
}
export function orderInput(env, now = Date.now()) {
  const { run, source, target, tip, binding, expiresAt } = decode(
    env.CLA_ORDER_CONTEXT,
  );
  const scope = revision(target),
    fork = revision(source);
  check(
    Buffer.from(
      JSON.stringify({
        run,
        source: fork,
        target: scope,
        tip,
        binding,
        expiresAt,
      }),
    ).toString("base64url") === env.CLA_ORDER_CONTEXT &&
      run === env.GITHUB_RUN_ID &&
      scope.baseSha === env.GITHUB_SHA &&
      id(expiresAt) &&
      expiresAt > now &&
      expiresAt - now <= 60000,
  );
  const decision = integrationDecision({
    source: fork,
    scope,
    tip,
    binding,
    agreement: approved.revision,
  });
  return { source: fork, target: scope, tip, binding, expiresAt, decision };
}
export function jobInput(env) {
  const role = env.GITHUB_JOB;
  check(
    ["reader", "merge", "intake"].includes(role) &&
      env.CLA_EXTERNAL_ENABLED === "true" &&
      env.CLA_COLLECTION_ENABLED === "true" &&
      env.CLA_INTEGRATION_REVIEW === "true" &&
      !env.POLICY_PRIVATE_KEY &&
      !env.CLA_ORDER_SESSION &&
      !env.CLA_SEALED_SESSION,
  );
  const expected = {
    reader: [
      "CLA_PRIVATE_PROOF",
      "CLA_COVERAGE_SIGNING_KEY",
      "CLA_WINDOW_APP_KEY",
      "CLA_WINDOW_IDS",
      "CLA_APPROVAL_APP_KEY",
      "CLA_APPROVAL_IDS",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
    ],
    merge: [
      "CLA_ORDER_CONTEXT",
      "CLA_HANDOFF_KEY",
      "CLA_MERGE_APP_KEY",
      "CLA_EXTERNAL_PROOF",
    ],
    intake: [
      "CLA_ORDER_CONTEXT",
      "CLA_HANDOFF_KEY",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
    ],
  };
  for (const name of new Set(Object.values(expected).flat()))
    check(Boolean(env[name]) === expected[role].includes(name));
  const input = role === "reader" ? privateInput(env) : orderInput(env);
  check(
    String(input.source.prNumber) === env.SOURCE_PR &&
      String(input.target.prNumber) === env.TARGET_PR &&
      input.source.headSha === env.SOURCE_HEAD &&
      input.target.headSha === env.TARGET_HEAD,
  );
  return input;
}
export async function exchangeJob(env, call, open, merge = coordinate) {
  const role = env.GITHUB_JOB;
  const input = jobInput(env);
  const admin = (path) => call("/repos/dadasco/kubecmdr/" + path);
  const verify = () =>
    inspectExternalDeployment(admin, env, input.source, input.target);
  await verify();
  const channel = await open(role);
  try {
    if (role === "intake") {
      check((await channel.read()) === "ready");
      await verify();
      const fresh = orderInput(env);
      const row = await withStorage("challenge", env, (read) => read());
      check(
        row.binding === fresh.binding &&
          row.status === "open" &&
          !row.relay &&
          Date.now() < fresh.expiresAt,
      );
      channel.send(sealSession(env, fresh.decision));
      check((await channel.read()) === "delivered");
    } else if (role === "reader") {
      const first = await channel.read();
      const row = await withStorage("challenge", env, (read) => read());
      check(
        row.relay?.round === 1 &&
          row.relay.run === env.GITHUB_RUN_ID &&
          row.relay.answer === null,
      );
      const { commitment, expiresAt, run } = row.relay;
      const reply = privateReaderChannel(env, call, {
        binding: row.binding,
        commitment,
        expiresAt,
        run,
      });
      channel.send(await reply(first));
      channel.send(await reply(await channel.read()));
    } else {
      const proof = decode(env.CLA_EXTERNAL_PROOF);
      check(
        Array.isArray(proof.guest) &&
          id(proof.issued) &&
          typeof proof.signature === "string",
      );
      const sealed = await channel.read();
      const policy = attachReviewReads((path) => admin(path), call, 1493706001);
      const result = await merge(
        { ...env, CLA_SEALED_SESSION: sealed },
        orderInput(env),
        {
          admin,
          policy,
          proof,
          call,
          exchange: async (digest) => {
            channel.send(digest);
            return channel.read();
          },
        },
      );
      check(typeof result === "string" && /^[a-f0-9]{40}$/.test(result));
    }
  } finally {
    channel.close();
  }
}
if (import.meta.main)
  try {
    const env = process.env;
    await exchangeJob(env, githubCall(env), async (role) =>
      connect(role, await identity(env, role, false, true), false, true),
    );
    console.log("Protected coordinator stage complete.");
  } catch {
    console.error(
      "Coordinator unconfirmed. Suspend issuance and reconcile privately. Do not retry.",
    );
    process.exitCode = 1;
  }
