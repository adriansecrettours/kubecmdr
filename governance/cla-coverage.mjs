// Offline adapter. Only trusted configuration supplies the key, agreement and
// clock. The private service must authenticate assent and representative authority.
import { randomBytes, verify } from "node:crypto";
import { checkComment } from "./cla-comment.mjs";
import { revision } from "./github.mjs";

const domain = "kubecmdr/cla-coverage/v1";
const maxAge = 60_000;

function check(ok) {
  if (!ok) throw Error("CLA coverage unavailable");
}

// Request a single signed snapshot for the whole revision. Never reuse a
// response after a failed request or expose service errors in a public check.
export async function readCoverage(
  pr,
  { publicKey, agreement, now, request, effectiveAt, readComment },
) {
  try {
    check(
      publicKey?.type === "public" && publicKey.asymmetricKeyType === "ed25519",
    );
    check(typeof agreement === "string" && /^[0-9a-f]{64}$/.test(agreement));
    check(Number.isSafeInteger(effectiveAt) && effectiveAt > 0);
    const scope = revision(pr);
    const nonce = randomBytes(32).toString("hex");
    const start = now();
    const { payload, signature } = await request({
      domain,
      nonce,
      ...scope,
      revision: agreement,
    });
    check(typeof payload === "string" && Buffer.byteLength(payload) <= 262144);
    check(Buffer.isBuffer(signature) && signature.length === 64);
    check(verify(null, Buffer.from(payload), publicKey, signature));
    const result = JSON.parse(payload);
    check(
      JSON.stringify(result) === payload &&
        result.domain === domain &&
        result.nonce === nonce,
    );
    const end = now();
    check([start, end, result.issuedAt].every(Number.isSafeInteger));
    check(
      start > 0 &&
        start <= result.issuedAt &&
        result.issuedAt <= end &&
        end - start < maxAge,
    );
    check(Array.isArray(result.receipts) && result.receipts.length > 0);
    const ids = new Set();
    const common = [
      ...Object.keys(scope),
      "id",
      "organizationId",
      "revision",
      "authorized",
      "revoked",
      "disputed",
      "acceptedAt",
      "expiresAt",
    ];
    function authenticate(record, extra) {
      check(
        record &&
          Object.keys(record).every(
            (key) => common.includes(key) || extra.includes(key),
          ),
      );
      check(
        record.revision === agreement &&
          Object.entries(scope).every(([k, v]) => record[k] === v),
      );
      check(
        Number.isSafeInteger(record.acceptedAt) &&
          record.acceptedAt >= effectiveAt &&
          record.acceptedAt <= result.issuedAt,
      );
      check(
        Number.isSafeInteger(record.expiresAt) &&
          record.expiresAt > end &&
          record.expiresAt <= result.issuedAt + maxAge,
      );
      check(
        record.authorized === true &&
          record.revoked === false &&
          record.disputed === false,
      );
      record.verified = true;
    }
    for (const receipt of result.receipts) {
      authenticate(receipt, ["grant", "commentId", "acceptancePR"]);
      check(
        Number.isSafeInteger(receipt.id) &&
          receipt.id > 0 &&
          Number.isSafeInteger(receipt.commentId) &&
          receipt.commentId > 0 &&
          Number.isSafeInteger(receipt.acceptancePR) &&
          receipt.acceptancePR > 0 &&
          !ids.has(receipt.id),
      );
      ids.add(receipt.id);
      if (receipt.organizationId === null) {
        check(!Object.hasOwn(receipt, "grant"));
      } else {
        check(
          Number.isSafeInteger(receipt.organizationId) &&
            receipt.organizationId > 0,
        );
        const grant = receipt.grant;
        authenticate(grant, ["representativeId", "authorityVerified"]);
        check(
          grant.organizationId === receipt.organizationId &&
            grant.id === receipt.id,
        );
        check(
          grant.authorityVerified === true &&
            Number.isSafeInteger(grant.representativeId) &&
            grant.representativeId > 0,
        );
      }
    }
    await verifyComments(result.receipts, {
      readComment,
      agreement,
      effectiveAt,
    });
    const checkedAt = now();
    check(
      Number.isSafeInteger(checkedAt) &&
        checkedAt >= end &&
        result.receipts.every(
          (r) =>
            r.expiresAt > checkedAt &&
            (!r.grant || r.grant.expiresAt > checkedAt),
        ),
    );
    // The policy independently matches each identity, owner and required approval.
    return result.receipts;
  } catch {
    throw Error("CLA coverage unavailable");
  }
}

export async function verifyComments(
  receipts,
  { readComment, agreement, effectiveAt },
) {
  for (const receipt of receipts) {
    check(receipt.revision === agreement);
    const evidence = await readComment(
      receipt.id,
      agreement,
      receipt.commentId,
      receipt.acceptancePR,
    );
    checkComment(evidence, receipt, effectiveAt);
  }
}
