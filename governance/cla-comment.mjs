// Offline only. The caller must authenticate the GitHub creation event,
// retain its original scope, and fetch fresh comment and edit history.
import { id } from "./github.mjs";

export function checkComment({ original, current }, receipt, effectiveAt) {
  function requireMatch(value) {
    if (!value) throw Error("CLA confirmation unavailable");
  }
  const { repoId, revision, acceptedAt } = receipt;
  requireMatch(id(effectiveAt) && acceptedAt >= effectiveAt);
  requireMatch(
    id(original.commentId) &&
      id(original.prNumber) &&
      original.commentId === receipt.commentId &&
      original.prNumber === receipt.acceptancePR,
  );
  requireMatch(
    original.senderId === receipt.id && original.action === "created",
  );
  for (const comment of [original, current]) {
    requireMatch(
      comment.repoId === repoId &&
        comment.isPullRequest === true &&
        comment.prNumber === original.prNumber &&
        comment.commentId === original.commentId &&
        comment.authorId === receipt.id &&
        comment.authorType === "User" &&
        comment.viaApp === false &&
        comment.createdAt === acceptedAt &&
        comment.lastEditedAt === null &&
        comment.body === `I agree to the kubecmdr CLA (SHA-256 ${revision}).`,
    );
  }
}
