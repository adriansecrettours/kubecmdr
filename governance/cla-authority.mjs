import { createHash, createPublicKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { approved } from "./cla-activation.mjs";
import { verifyCustodianPin, githubApprovals } from "./cla-approvals.mjs";
import { decisionKey, custodianSource } from "./cla-custodian.mjs";
import { approvalWindow } from "./cla-window.mjs";
import { privateReader } from "./cla-reader.mjs";
import { coveragePin, loadSigner } from "./cla-signing.mjs";
import { intakeAdapter } from "./cla-intake.mjs";
import { withStorage } from "./cla-storage.mjs";
import { integrationCoverage } from "./cla-integration.mjs";
import { matches, revision } from "./github.mjs";

function check(ok) {
  if (!ok) throw Error("Private approval unavailable");
}

// Pins come only from the protected reader. Use a separate cutoff commitment:
// the commissioning probe also commits to a suspended window's update time.
export async function bindApproval(
  { call, repositoryId, variable, treePin, cutoffPin },
  now,
  key,
  proof,
  deployment,
) {
  const { tip, signer, text } = await verifyCustodianPin(
    call,
    repositoryId,
    treePin,
  );
  const currentCommit = approvalWindow({
    expected: tip,
    now,
    get: () => variable("CLA_APPROVAL_WINDOW"),
    async recoveryCutoff() {
      const c = await variable("CLA_RECOVERY_CUTOFF");
      const time = Date.parse(c.value);
      check(
        c.name === "CLA_RECOVERY_CUTOFF" &&
          new Date(time).toISOString() === c.value &&
          createHash("sha256")
            .update(
              JSON.stringify([
                "kubecmdr/cla-live-cutoff/v1",
                c.value,
                c.updated_at,
              ]),
            )
            .digest("hex") === cutoffPin,
      );
      return time;
    },
  });
  const currentDigest = githubApprovals({
    repositoryId,
    deployment,
    call,
    currentCommit,
    keyId: signer,
    pin: text,
    readProof: async (lookup) => {
      check(lookup === key);
      return proof;
    },
  });
  await currentDigest(key);
  return { currentCommit, currentDigest };
}

// Trusted private coordinator only. The source and detached proof are pinned
// independently of the integration reader. No grant or reusable receipt leaves.
export async function evaluateApproval(
  env,
  { source, target, proof, read, call, challenge },
  apps,
) {
  const scope = revision(source),
    integration = revision(target);
  check(
    scope.repoId === 1493706001 &&
      scope.sourceRepoId !== scope.repoId &&
      Buffer.isBuffer(proof.signature) &&
      proof.signature.length === 64,
  );
  const now = Date.now;
  const key = decisionKey(scope, approved);
  const authority = await bindApproval(
    apps,
    now,
    key,
    {
      digest: proof.digest,
      signature: Buffer.from(proof.signature),
    },
    { run: env.GITHUB_RUN_ID, target: integration },
  );
  const terms = await readFile("CLA.md"),
    notice = await readFile("docs/contributor-privacy.md");
  const activationRecord = await readFile("docs/cla-activation.md");
  return await withStorage(
    "reader",
    env,
    async (store, readObject, requireOpen) => {
      const options = { policy: approved, terms, notice, now, call, store };
      const { request } = privateReader(scope, {
        ...options,
        ...authority,
        activationRecord,
        collectionEnabled: env.CLA_COLLECTION_ENABLED,
        encodedKey: env.CLA_COVERAGE_SIGNING_KEY,
        readObject,
        requireOpen,
      });
      const { readComment } = intakeAdapter(options);
      const publicKey = createPublicKey({
        key: Buffer.from(coveragePin, "base64"),
        format: "der",
        type: "spki",
      });
      // Ownership comes from the signed decision, never the workflow or PR.
      const binding = authority.currentCommit.binding();
      check((await requireOpen(binding, challenge?.pending)) === true);
      const snapshot = await custodianSource({
        policy: approved,
        now,
        readObject,
        currentDigest: authority.currentDigest,
      })(scope);
      const owners = new Map(
        snapshot.people.map((p) => [p.id, p.organizationId]),
      );
      const io = {
        read: async () => {
          const observed = await read();
          check(
            matches(scope, observed.source) &&
              matches(integration, observed.target),
          );
          return { ...observed, owners: new Map(owners) };
        },
        provider: {
          publicKey,
          agreement: approved.revision,
          effectiveAt: approved.collectionAt,
          now,
          request,
          readComment,
        },
      };
      let response;

      if (challenge) {
        const pending = challenge.pending?.relay;
        check(
          pending?.answer === null &&
            challenge.run === env.GITHUB_RUN_ID &&
            challenge.run === pending.run &&
            challenge.challenge === pending.challenge &&
            challenge.control.binding === challenge.pending.binding &&
            challenge.control.expiresAt === pending.expiresAt &&
            challenge.control.commitment === pending.commitment,
        );
        const { readerResponse } = await import("./cla-coordinator.mjs");
        response = await readerResponse(
          io,
          loadSigner(env.CLA_COVERAGE_SIGNING_KEY),
          {
            ...challenge,
            control: {
              ...challenge.control,
              tip: await authority.currentCommit(),
            },
          },
          {
            binding,
            tip: await authority.currentCommit(),
            deadline: authority.currentCommit.deadline(),
          },
        );
      } else {
        const bound = await integrationCoverage(io);
        check(
          matches(integration, bound.target) && matches(scope, bound.source),
        );
      }
      await authority.currentDigest(key);
      check(
        (await requireOpen(binding, challenge?.pending)) === true &&
          authority.currentCommit.binding() === binding,
      );
      return response;
    },
  );
}
