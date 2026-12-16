import { actionReview } from "./openai.mjs";
import { appendFileSync } from "node:fs";
import { codexReview } from "./codex.mjs";
import { reconcile, refresh } from "./app.mjs";
import { productionClient } from "./evidence.mjs";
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
if (import.meta.main) {
  try {
    const config = nativeConfig(process.env);
    const api = await installation(config, process.env.POLICY_PRIVATE_KEY);
    const env = process.env;
    const manual = env.CODEX_PR || env.CODEX_HEAD;
    const codex = codexReview(api, config, env);
    const direct = actionReview(api, config, env);
    const client = productionClient(api, config, async (rev, diff, engine) => {
      if (engine === "codex") return codex(rev, diff);
      verify(!manual && engine === "allow");
      return direct(rev, diff);
    });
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
