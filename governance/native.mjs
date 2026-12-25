import { readFile } from "node:fs/promises";
import { opening, invitation, eligible } from "./cla-activation.mjs";
import { liveParity } from "./parity-proof.mjs";
import { connectorEvidence } from "./connector.mjs";
import { refresh } from "./app.mjs";
import { matches, revision } from "./github.mjs";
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
      env.GITHUB_JOB === "verify" &&
      // Keep invalidation running even when native verification is disabled.
      env.POLICY_PRIVATE_KEY?.trim(),
  );
  return config;
}
export function reviewClient(api, config, env) {
  const client = productionClient(api, config);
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
  const observed = new Map();
  return {
    ...client,
    async read(repo, number) {
      const pr = await client.read(repo, number);
      observed.set(number, pr);
      return pr;
    },
    async publish(check) {
      // A completed review may wait in the serialized publication queue.
      // Never gate revocation on a successful read of the new head.
      if (check.conclusion === "success") {
        await liveParity(api, revision(check));
        await verifyCurrent(check);
      }
      const pr = observed.get(check.prNumber);
      if (
        pr &&
        check.sourceRepoId !== check.repoId &&
        check.conclusion === "failure"
      ) {
        let invite = false;
        if (
          config.collection === true &&
          eligible(pr) &&
          matches(revision(check), pr) &&
          pr.baseSha === config.trustedBase
        ) {
          try {
            const source = await api.claParticipants(pr.prNumber);
            invite =
              source.isDraft === false &&
              source.createdAt === pr.createdAt &&
              source.sourceRepoId === pr.sourceRepoId &&
              source.baseSha === pr.baseSha &&
              source.headSha === pr.headSha &&
              source.contributors.size <= 100 &&
              !source.contributors.has(config.maintainerId);
          } catch {
            // Missing authorship evidence must never prevent revocation.
          }
        }
        return client.publish(check, invitation(pr, invite));
      }
      return client.publish(check);
    },
    async evidence(pr) {
      const evidence = await client.evidence(pr);
      // The App compares the snapshot before and after review and after publication.
      if (evidence.state.impact?.engine === "native") {
        evidence.state.connector = await readNative(pr);
        const binding = evidence.state.integration?.reviewBinding;
        if (typeof binding === "string")
          verify(binding === "codex:" + evidence.state.connector.digest);
        evidence.state.parity = await liveParity(api, revision(pr));
      }
      return evidence;
    },
    async review(rev, engine) {
      verify(engine === "native");
      const proof = await readNative(rev);
      return {
        ...proof,
        verified: true,
        conclusion: "success",
        expiresAt: client.now() + 180000,
      };
    },
  };
}

export async function runPolicy(
  env,
  authenticate = installation,
  report = console.error,
) {
  let stage = "Configuration";
  try {
    const config = nativeConfig(env);
    // A missing file must suppress invitations without interrupting revocation.
    try {
      config.collection = opening(
        env.CLA_COLLECTION_ENABLED,
        await readFile("CLA.md"),
        await readFile("docs/contributor-privacy.md"),
        await readFile("docs/cla-activation.md"),
        Date.now(),
      );
    } catch {
      config.collection = false;
    }
    config.integrationReview =
      config.collection === true && env.CLA_INTEGRATION_REVIEW === "true";
    stage = "App authentication";
    const api = await authenticate(config, env.POLICY_PRIVATE_KEY);
    await refresh(config.repoId, reviewClient(api, config, env), (phase) => {
      stage = phase;
    });
    return 0;
  } catch {
    // Public logs must never include raw exceptions, API responses or PR data.
    report(stage + " failed.");
    report(
      "Policy verification incomplete. Freeze merges and check the policy App and GitHub evidence.",
    );
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runPolicy(process.env);
