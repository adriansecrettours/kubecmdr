import { connectorEvidence } from "./connector.mjs";
import { actionReview } from "./openai.mjs";
import { appendFileSync } from "node:fs";
import { codexReview } from "./codex.mjs";
import { reconcile, refresh } from "./app.mjs";
import { totalLimit } from "./batches.mjs";
import { matches, revision } from "./github.mjs";
import { changes, productionClient } from "./evidence.mjs";
import {
  installation,
  requireEvidence as verify,
  validate,
} from "./installation.mjs";
import { templates } from "./prepare.mjs";

export function nativeConfig(env) {
  const config = {
    ...templates().config,
    trustedBase: env.GITHUB_SHA,
    installationId: Number(env.POLICY_INSTALLATION_ID),
  };
  validate(config);
  verify(
    env.GITHUB_REPOSITORY === "dadasco/kubecmdr" &&
      env.GITHUB_REPOSITORY_ID === String(config.repoId) &&
      /^[a-f0-9]{40}$/.test(config.trustedBase) &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/.github/workflows/openai-policy.yml@refs/heads/main" &&
      ["workflow_run", "schedule", "workflow_dispatch", "push"].includes(
        env.GITHUB_EVENT_NAME,
      ) &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.POLICY_ENABLED === "true" &&
      (env.GITHUB_JOB === "publish" ||
        (env.OPENAI_API_KEY?.trim() &&
          /^[a-zA-Z0-9._-]{1,100}$/.test(env.OPENAI_MODEL ?? ""))) &&
      env.POLICY_PRIVATE_KEY?.trim(),
  );
  return config;
}
export function reviewClient(
  api,
  config,
  env,
  direct = actionReview(api, config, env),
) {
  const client = productionClient(api, config, codexReview(api, config, env));
  const nativeEnabled =
    env.NATIVE_REVIEW_ENABLED === "true" &&
    env.GITHUB_JOB === "verify" &&
    !env.CODEX_PR &&
    !env.CODEX_HEAD;
  async function verifyCurrent(target) {
    const rev = revision(target);
    const current = await client.read(rev.repoId, rev.prNumber);
    verify(
      rev.baseSha === config.trustedBase &&
        current.ready &&
        matches(rev, current) &&
        current.authorId === config.maintainerId &&
        current.base === "main" &&
        (await api("branches/main")).commit.sha === rev.baseSha,
    );
  }
  const readNative = async (rev) => {
    verify(
      nativeEnabled &&
        rev.repoId === config.repoId &&
        rev.sourceRepoId === config.repoId &&
        rev.baseSha === config.trustedBase,
    );
    const proof = await connectorEvidence(api, rev);
    await verifyCurrent(rev);
    return proof;
  };
  return {
    ...client,
    async publish(check) {
      // A completed review may wait in the serialized publication queue.
      // Never gate revocation on a successful read of the new head.
      if (check.conclusion === "success") await verifyCurrent(check);
      return client.publish(check);
    },
    async evidence(pr) {
      const evidence = await client.evidence(pr);
      // The App compares the snapshot before and after review and after publication.
      if (evidence.state.impact?.engine === "native") {
        evidence.state.connector = await readNative(pr);
      }
      return evidence;
    },
    async review(rev, engine) {
      if (engine === "native") {
        const proof = await readNative(rev);
        return {
          ...proof,
          verified: true,
          conclusion: "success",
          expiresAt: client.now() + 180000,
        };
      }
      // Codex keeps the existing single-session size and disclosure checks.
      if (engine === "codex") return client.review(rev, engine);
      verify(
        engine === "allow" &&
          !env.CODEX_PR &&
          !env.CODEX_HEAD &&
          rev.baseSha === config.trustedBase &&
          rev.repoId === config.repoId &&
          rev.sourceRepoId === config.repoId,
      );
      const diff = await changes(api, rev, totalLimit);
      const recheck = () => verifyCurrent(rev);
      await recheck();
      return direct(rev, diff, recheck);
    },
  };
}

if (import.meta.main) {
  try {
    const config = nativeConfig(process.env);
    const api = await installation(config, process.env.POLICY_PRIVATE_KEY);
    const env = process.env;
    const manual = env.CODEX_PR || env.CODEX_HEAD;
    const client = reviewClient(api, config, env);
    if (!manual) {
      verify(env.GITHUB_JOB === "verify");
      await refresh(config.repoId, client);
    } else {
      verify(
        env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
          env.GITHUB_ACTOR_ID === String(config.maintainerId) &&
          env.CODEX_ENABLED === "true" &&
          /^[1-9]\d*$/.test(env.CODEX_PR) &&
          /^[a-f0-9]{40}$/.test(env.CODEX_HEAD),
      );
      const outcome = await reconcile(
        config.repoId,
        Number(env.CODEX_PR),
        client,
      );
      if (env.GITHUB_JOB === "verify") {
        verify(outcome?.prompt);
        appendFileSync(
          env.GITHUB_OUTPUT,
          "payload=" + Buffer.from(outcome.prompt).toString("base64") + "\n",
        );
      } else verify(outcome === true);
    }
  } catch {
    console.error(
      "Policy verification incomplete. Freeze merges and check the policy App and GitHub evidence.",
    );
    process.exitCode = 1;
  }
}
