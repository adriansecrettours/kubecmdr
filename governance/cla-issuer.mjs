// Private boundary. The resolver must join the complete current participant
// list to independent custodian decisions. Never use PR fields as decisions.
import { sign } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { id, matches, revision } from "./github.mjs";
import { participants } from "./cla-github.mjs";
import { checkComment } from "./cla-comment.mjs";

function check(value) {
  if (!value) throw Error("CLA issuance unavailable");
}
// Only the protected reader supplies both adapters. The custodian supplies
// ownership and grants, never the authoritative set of participants.
export function coverageResolver(sources) {
  return async (query) => {
    try {
      const scope = revision(query);
      check(scope.repoId === 1493706001 && scope.baseSha !== scope.headSha);
      const current = await participants(
        sources.call,
        scope.prNumber,
        sources.now(),
      );
      const accounts = current.contributors;
      check(
        scope.sourceRepoId !== scope.repoId &&
          current.isDraft === false &&
          current.sourceRepoId === scope.sourceRepoId &&
          current.baseSha === scope.baseSha &&
          current.headSha === scope.headSha &&
          accounts.size <= 100 &&
          !accounts.has(152498),
      ); // The sole maintainer must be an independent reviewer.
      const snapshot = structuredClone(
        await sources.readDecisions({ ...scope }),
      );
      check(
        matches(scope, snapshot) &&
          snapshot.createdAt === current.createdAt &&
          snapshot.complete === true &&
          snapshot.open === true &&
          Array.isArray(snapshot.people) &&
          snapshot.people.length === accounts.size,
      );
      for (const person of snapshot.people) check(accounts.delete(person.id));
      check(accounts.size === 0);
      return snapshot;
    } catch {
      throw Error("CLA issuance unavailable");
    }
  };
}

export async function issueCoverage(
  query,
  {
    privateKey,
    agreement,
    now,
    collectionAt,
    effectiveAt,
    readComment,
    resolve,
  },
) {
  try {
    const scope = revision(query);
    const { domain, nonce } = query;
    const start = now();
    check(
      privateKey?.type === "private" &&
        privateKey.asymmetricKeyType === "ed25519" &&
        scope.repoId === 1493706001 &&
        domain === "kubecmdr/cla-coverage/v1" &&
        typeof nonce === "string" &&
        /^[a-f0-9]{64}$/.test(nonce) &&
        typeof agreement === "string" &&
        /^[a-f0-9]{64}$/.test(agreement) &&
        query.revision === agreement,
    );
    check(
      [start, effectiveAt, collectionAt].every(id) &&
        effectiveAt <= collectionAt &&
        collectionAt <= start,
    );
    const snapshot = structuredClone(await resolve({ ...scope }));
    const { people, decisions, open, complete, createdAt } = snapshot;
    check(
      matches(scope, snapshot) &&
        open === true &&
        complete === true &&
        id(snapshot.validUntil) &&
        snapshot.validUntil > start &&
        snapshot.validUntil <= start + 60000 &&
        id(createdAt) &&
        createdAt >= collectionAt &&
        createdAt <= start &&
        Array.isArray(people) &&
        Array.isArray(decisions) &&
        people.length > 0 &&
        people.length <= 100 &&
        people.length === decisions.length,
    );
    const seen = new Set();
    const receipts = [];
    for (const person of people) {
      const { id: account, organizationId } = person;
      check(
        id(account) &&
          !seen.has(account) &&
          (organizationId === null || id(organizationId)),
      );
      seen.add(account);
      const rows = decisions.filter((r) => r.id === account);
      check(rows.length === 1);
      const [row] = rows;
      function current(r, threshold) {
        check(
          matches(scope, r) &&
            r.id === account &&
            r.organizationId === organizationId &&
            r.revision === agreement &&
            r.authorized === true &&
            r.revoked === false &&
            r.disputed === false &&
            id(r.acceptedAt) &&
            r.acceptedAt >= threshold &&
            r.acceptedAt <= start &&
            id(r.expiresAt) &&
            r.expiresAt > start,
        );
        return {
          ...scope,
          id: account,
          organizationId,
          revision: agreement,
          authorized: true,
          revoked: false,
          disputed: false,
          acceptedAt: r.acceptedAt,
          expiresAt: Math.min(snapshot.validUntil, r.expiresAt),
        };
      }
      const { commentId, acceptancePR } = row;
      const receipt = {
        ...current(row, collectionAt),
        commentId,
        acceptancePR,
      };
      check(
        id(commentId) && id(acceptancePR) && row.pendingAtAcceptance === true,
      );
      // Reuse is prospective only. An earlier submission cannot inherit assent.
      check(
        acceptancePR === scope.prNumber
          ? createdAt <= row.acceptedAt
          : createdAt > row.acceptedAt,
      );
      if (organizationId === null) check(!Object.hasOwn(row, "grant"));
      else {
        const grant = current(row.grant, effectiveAt);
        check(
          row.grant.authorityVerified === true &&
            id(row.grant.representativeId),
        );
        receipt.grant = {
          ...grant,
          authorityVerified: true,
          representativeId: row.grant.representativeId,
        };
        receipt.expiresAt = Math.min(receipt.expiresAt, grant.expiresAt);
      }
      checkComment(
        await readComment(account, agreement, commentId, acceptancePR),
        receipt,
        collectionAt,
      );
      receipts.push(receipt);
    }
    check(isDeepStrictEqual(snapshot, await resolve({ ...scope })));
    const issuedAt = now();
    check(
      id(issuedAt) &&
        issuedAt >= start &&
        receipts.every((r) => issuedAt < r.expiresAt),
    );
    const payload = JSON.stringify({ domain, nonce, issuedAt, receipts });
    return { payload, signature: sign(null, Buffer.from(payload), privateKey) };
  } catch {
    throw Error("CLA issuance unavailable");
  }
}
