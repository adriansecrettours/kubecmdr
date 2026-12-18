// Offline diagnostic for a future rollout. Never grants authority to merge.
import { drift, nativeParityRules } from "./rules.mjs";
import { id } from "./github.mjs";

function requireEvidence(ok) {
  if (!ok) throw Error("Merge rule evidence incomplete");
}

export function authorityPreview({
  policy,
  release,
  merger,
  bot,
  main,
  authority,
}) {
  const actors = [policy, release, merger, bot, 15368];
  requireEvidence(
    actors.every(id) &&
      new Set(actors).size === actors.length &&
      id(main) &&
      id(authority) &&
      main !== authority,
  );
  const plan = nativeParityRules(policy, release);
  return {
    main: plan.main,
    authority: {
      name: "CLA merge authority",
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["refs/heads/main"], exclude: [] } },
      bypass_actors: [
        {
          actor_type: "Integration",
          actor_id: merger,
          bypass_mode: "pull_request",
        },
      ],
      rules: [{ type: "update" }],
    },
  };
}

// Supply independently pinned IDs and revisions. Capture the rules and suite
// before deleting any test rules. GitHub then removes their source IDs.
export function auditMerge(ids, { before, after }, { main, authority, suite }) {
  const plan = authorityPreview(ids);
  const sha = (s) =>
    typeof s === "string" && /^[a-f0-9]{40}$/.test(s) && s !== "0".repeat(40);
  requireEvidence(
    sha(before) &&
      sha(after) &&
      before !== after &&
      [main, authority].every(
        (r) =>
          r.source_type === "Repository" && r.source === "dadasco/kubecmdr",
      ) &&
      main.id === ids.main &&
      authority.id === ids.authority &&
      drift(plan, { main, authority }).length === 0 &&
      id(suite.id) &&
      suite.repository_id === 1493706001 &&
      suite.ref === "refs/heads/main" &&
      suite.actor_id === ids.bot &&
      suite.before_sha === before &&
      suite.after_sha === after &&
      suite.result === "bypass",
  );
  const evaluations = suite.rule_evaluations;
  requireEvidence(
    Array.isArray(evaluations) &&
      evaluations.length === plan.main.rules.length + 1,
  );
  for (const group of ["main", "authority"]) {
    const ruleset = plan[group];
    for (const rule of ruleset.rules) {
      const rows = evaluations.filter((row) => row.rule_type === rule.type);
      const item = rows[0];
      requireEvidence(
        rows.length === 1 &&
          item.enforcement === "active" &&
          item.rule_source?.type === "ruleset" &&
          item.rule_source.id === ids[group] &&
          item.rule_source.name === ruleset.name &&
          item.result === (group === "main" ? "pass" : "fail"),
      );
    }
  }
}
