import { actionReview, ReviewError } from "./openai.mjs";
import { refresh } from "./app.mjs";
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
      env.OPENAI_API_KEY?.trim() &&
      /^[a-zA-Z0-9._-]{1,100}$/.test(env.OPENAI_MODEL ?? "") &&
      env.POLICY_PRIVATE_KEY?.trim(),
  );
  return config;
}
if (import.meta.main) {
  let stage = "Configuration";
  try {
    const config = nativeConfig(process.env);
    stage = "App authentication";
    const api = await installation(config, process.env.POLICY_PRIVATE_KEY);
    stage = "Policy refresh";
    await refresh(
      config.repoId,
      productionClient(api, config, actionReview(api, config, process.env)),
    );
  } catch (error) {
    console.error(
      error instanceof ReviewError ? error.message : stage + " failed.",
    );
    console.error(
      "Policy verification incomplete. Freeze merges and check the policy App and GitHub evidence.",
    );
    process.exitCode = 1;
  }
}
