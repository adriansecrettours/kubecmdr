import { createHash } from "node:crypto";
import { id, matches, revision } from "./github.mjs";

const domain = "kubecmdr/cla-decisions/v1";
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const digest = (value) =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function check(ok) {
  if (!ok) throw Error("Private CLA decision unavailable");
}
function fields(row, names) {
  check(
    row &&
      Object.keys(row).length === names.length &&
      names.every((key) => Object.hasOwn(row, key)),
  );
}

export function decisionKey(target, { revision: agreement, privacy }) {
  const scope = revision(target);
  check(
    scope.repoId === 1493706001 &&
      scope.headSha !== scope.baseSha &&
      digest(agreement) &&
      digest(privacy),
  );
  return hash(
    JSON.stringify({ domain, ...scope, revision: agreement, privacy }),
  );
}

// currentDigest must consult the custodian independently of the object store.
// Never accept the digest from the PR, the stored envelope or a cached receipt.
export function custodianSource({ policy, now, currentDigest, readObject }) {
  const { revision: agreement, privacy } = policy;
  return async (target) => {
    try {
      const scope = revision(target);
      const key = decisionKey(scope, policy);
      const start = now();
      const pin = await currentDigest(key);
      check(id(start) && digest(pin));
      const bytes = await readObject(key);
      check(
        Buffer.isBuffer(bytes) && bytes.length <= 262144 && hash(bytes) === pin,
      );
      const envelope = JSON.parse(bytes.toString("utf8"));
      check(Buffer.from(JSON.stringify(envelope)).equals(bytes));
      fields(envelope, ["domain", "revision", "privacy", "snapshot"]);
      check(
        envelope.domain === domain &&
          envelope.revision === agreement &&
          envelope.privacy === privacy,
      );
      const s = envelope.snapshot;
      fields(s, [
        ...Object.keys(scope),
        "open",
        "complete",
        "createdAt",
        "validUntil",
        "people",
        "decisions",
      ]);
      check(
        matches(scope, s) &&
          s.complete === true &&
          s.open === true &&
          id(s.createdAt) &&
          s.createdAt <= start &&
          id(s.validUntil),
      );
      check(
        Array.isArray(s.people) &&
          s.people.length > 0 &&
          s.people.length <= 100 &&
          Array.isArray(s.decisions) &&
          s.decisions.length === s.people.length,
      );
      let expiry = s.validUntil;
      const seen = new Set();
      for (const person of s.people) {
        fields(person, ["id", "organizationId"]);
        check(
          id(person.id) &&
            !seen.has(person.id) &&
            (person.organizationId === null || id(person.organizationId)),
        );
        seen.add(person.id);
        const row = s.decisions.find((d) => d.id === person.id);
        function current(r, extra) {
          fields(r, [
            ...Object.keys(scope),
            "id",
            "organizationId",
            "revision",
            "authorized",
            "disputed",
            "revoked",
            "acceptedAt",
            "expiresAt",
            ...extra,
          ]);
          check(
            matches(scope, r) &&
              matches(person, r) &&
              r.revision === agreement &&
              r.authorized === true &&
              r.disputed === false &&
              r.revoked === false &&
              id(r.acceptedAt) &&
              r.acceptedAt <= start &&
              id(r.expiresAt) &&
              r.expiresAt > start,
          );
          expiry = Math.min(expiry, r.expiresAt);
        }
        const company = person.organizationId !== null;
        current(row, [
          "commentId",
          "acceptancePR",
          "pendingAtAcceptance",
          ...(company ? ["grant"] : []),
        ]);
        check(
          id(row.commentId) &&
            id(row.acceptancePR) &&
            row.pendingAtAcceptance === true,
        );
        if (company) {
          current(row.grant, ["authorityVerified", "representativeId"]);
          check(
            row.grant.authorityVerified === true &&
              id(row.grant.representativeId),
          );
        }
      }
      check((await currentDigest(key)) === pin);
      const end = now();
      check(id(end) && end >= start && end < expiry);
      return s;
    } catch {
      throw Error("Private CLA decision unavailable");
    }
  };
}
