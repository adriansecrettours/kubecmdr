// Offline only. Run on the custodian's trusted device, never in CI or PR code.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
} from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { approvalMessage } from "./cla-approvals.mjs";
import { custodianSource } from "./cla-custodian.mjs";
import { coveragePin } from "./cla-signing.mjs";
import { id, revision } from "./github.mjs";

function check(ok) {
  if (!ok) throw Error("CLA custodian signing unavailable");
}

// Consume the caller's passphrase buffer. Never take a passphrase from argv,
// environment variables, a workflow, a file in the repo or a PR payload.
export function unlockCustodian(pem, passphrase, pin) {
  try {
    check(
      Buffer.isBuffer(passphrase) &&
        passphrase.length > 0 &&
        Buffer.isBuffer(pem) &&
        pem.length < 4096 &&
        /^-----BEGIN ENCRYPTED PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END ENCRYPTED PRIVATE KEY-----\r?\n?$/.test(
          pem.toString("utf8"),
        ),
    );
    const key = createPrivateKey({ key: pem, format: "pem", passphrase });
    check(
      key.asymmetricKeyType === "ed25519" &&
        pin !== coveragePin &&
        createPublicKey(key)
          .export({ format: "der", type: "spki" })
          .toString("base64") === pin,
    );
    let unlocked = key;
    return (target, options) => {
      const signingKey = unlocked;
      unlocked = null;
      return signDecision(signingKey, target, options);
    };
  } catch {
    throw Error("CLA custodian signing unavailable");
  } finally {
    if (Buffer.isBuffer(passphrase)) passphrase.fill(0);
  }
}

// Use the independently prepared local envelope, never a downloaded backup
// as evidence of consent. The custodian must independently reconstruct each
// decision and grant for this exact window. No pre-approved boolean suffices.
async function signDecision(
  privateKey,
  target,
  { policy, now, currentCommit, reviewed, confirm, currentDigest, deployment },
) {
  try {
    check(privateKey);
    const scope = revision(target);
    const job =
      deployment === undefined ? undefined : structuredClone(deployment);
    if (job)
      check(
        job.target.baseSha === scope.baseSha &&
          job.target.prNumber !== scope.prNumber &&
          job.target.headSha !== scope.headSha,
      );
    check(Buffer.isBuffer(reviewed) && reviewed.length <= 262144);
    const bytes = Buffer.from(reviewed);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const start = now();
    const tip = await currentCommit();
    const binding = currentCommit.binding();
    check(id(start) && typeof tip === "string" && /^[a-f0-9]{40}$/.test(tip));
    let lookup;
    const read = custodianSource({
      policy: { ...policy },
      now,
      currentDigest: async (key) => {
        lookup ??= key;
        check(key === lookup && (await currentDigest(key, binding)) === digest);
        return digest;
      },
      readObject: async () => bytes,
    });
    const snapshot = await read(scope);
    for (const row of snapshot.decisions) {
      for (const kind of row.grant
        ? ["individual", "company"]
        : ["individual"]) {
        const expected = kind === "company" ? row.grant : row;
        const result = await confirm({
          scope: { ...scope },
          account: row.id,
          kind,
          binding,
        });
        check(
          result?.binding === binding &&
            result.kind === kind &&
            isDeepStrictEqual(result.record, expected),
        );
      }
    }
    // Revalidate the exact record after independent review, including expiry,
    // withdrawal and any change to the window while the operator was working.
    check(
      (await currentCommit()) === tip && currentCommit.binding() === binding,
    );
    await read(scope);
    check((await currentCommit()) === tip);
    const end = now();
    check(
      id(end) &&
        end >= start &&
        end - start < 60000 &&
        end < snapshot.validUntil &&
        snapshot.decisions.every(
          (r) => end < r.expiresAt && (!r.grant || end < r.grant.expiresAt),
        ) &&
        currentCommit.binding() === binding,
    );
    return {
      digest,
      signature: sign(
        null,
        approvalMessage(lookup, digest, binding, job),
        privateKey,
      ),
    };
  } catch {
    throw Error("CLA custodian signing unavailable");
  }
}

// Return only to the private operator's in-memory handoff. Never print this
// envelope or send it as a workflow dispatch input.
export async function preparePrivateInput(once, source, options, deployment) {
  const scope = revision(source);
  const target = revision(deployment.target);
  const run = deployment.run;
  const { digest, signature } = await once(scope, {
    ...options,
    deployment: { run, target },
  });
  return Buffer.from(
    JSON.stringify({
      source: scope,
      target,
      run,
      digest,
      signature: signature.toString("base64url"),
    }),
  ).toString("base64url");
}

// Private, one-way custodian instruction. The caller supplies the protected
// run and main SHA, independently verified source revision and key tuple.
export async function prepareWithdrawal(pem, passphrase, record) {
  try {
    const { withdrawalMessage, withdrawalTarget } =
      await import("./cla-withdrawal.mjs");
    const { run, base, repositoryId, tip, signer, text } = record;
    const target = revision(record.target),
      issued = Date.now();
    check(
      Buffer.isBuffer(passphrase) &&
        passphrase.length > 0 &&
        Buffer.isBuffer(pem) &&
        pem.length < 4096 &&
        pem.toString().startsWith("-----BEGIN ENCRYPTED PRIVATE KEY-----"),
    );
    const key = createPrivateKey({ format: "pem", key: pem, passphrase });
    check(
      key.asymmetricKeyType === "ed25519" &&
        createPublicKey(key)
          .export({ format: "der", type: "spki" })
          .toString("base64") === text,
    );
    const signature = sign(
      null,
      withdrawalMessage({ run, base, issued, target }),
      key,
    ).toString("base64url");
    const raw = Buffer.from(
      JSON.stringify({
        run,
        base,
        issued,
        target,
        repositoryId,
        tip,
        signer,
        text,
        signature,
      }),
    ).toString("base64url");
    withdrawalTarget(
      { GITHUB_RUN_ID: run, GITHUB_SHA: base, CLA_WITHDRAWAL: raw },
      Date.now(),
    );
    return raw;
  } finally {
    if (Buffer.isBuffer(passphrase)) passphrase.fill(0);
  }
}
