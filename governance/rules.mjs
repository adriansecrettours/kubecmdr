function ruleset(name, target, ref, rules, bypass_actors = []) {
  return {
    name,
    target,
    enforcement: "active",
    bypass_actors,
    conditions: { ref_name: { include: [ref], exclude: [] } },
    rules,
  };
}

export const repositorySettings = Object.freeze({
  allow_merge_commit: true,
  delete_branch_on_merge: true,
});

export function desiredRules(appId, releaseActorId) {
  if (
    ![appId, releaseActorId].every(
      (id) => Number.isSafeInteger(id) && id > 0 && id !== 15368,
    ) ||
    appId === releaseActorId
  )
    throw new TypeError(
      "Supply distinct positive policy and release App IDs separate from GitHub Actions",
    );
  return {
    repository: { ...repositorySettings },
    main: ruleset("Protected main", "branch", "refs/heads/main", [
      { type: "deletion" },
      { type: "non_fast_forward" },
      { type: "required_signatures" },
      {
        type: "pull_request",
        parameters: {
          allowed_merge_methods: ["merge"],
          dismiss_stale_reviews_on_push: true,
          require_code_owner_review: false,
          require_last_push_approval: false,
          // The required App check enforces sole-maintainer eligibility and review.
          required_approving_review_count: 0,
          required_review_thread_resolution: true,
        },
      },
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: true,
          required_status_checks: [
            { context: "kubecmdr-policy", integration_id: appId },
            { context: "laptop/docs-release", integration_id: appId },
            { context: "laptop/unit-tests", integration_id: appId },
            { context: "laptop/dependencies", integration_id: appId },
          ],
        },
      },
    ]),
    creation: ruleset(
      "Release tag creation",
      "tag",
      "refs/tags/v*",
      [{ type: "creation" }],
      [
        {
          actor_type: "Integration",
          actor_id: releaseActorId,
          bypass_mode: "always",
        },
      ],
    ),
    immutable: ruleset("Immutable release tags", "tag", "refs/tags/v*", [
      { type: "update" },
      { type: "deletion" },
    ]),
  };
}

// A source-only launch grants no release authority, even to the release App.
export function sourceRules(policyId, releaseId) {
  const rules = desiredRules(policyId, releaseId);
  rules.creation.bypass_actors = [];
  return rules;
}

// Compare owned fields only. Missing bypass data is not proof of an empty list.
export function drift(expected, actual) {
  const issues = [];
  function compare(want, seen, path) {
    if (Array.isArray(want)) {
      if (!Array.isArray(seen) || seen.length !== want.length)
        return issues.push(path);
      want.forEach((value, i) => {
        if (path.endsWith(".rules"))
          compare(
            value,
            seen.find((rule) => rule?.type === value.type),
            path + "." + value.type,
          );
        else compare(value, seen[i], path + "[" + i + "]");
      });
    } else if (want && typeof want === "object") {
      if (!seen || typeof seen !== "object" || Array.isArray(seen))
        return issues.push(path);
      for (const [key, value] of Object.entries(want))
        compare(value, seen[key], path + "." + key);
    } else if (want !== seen) issues.push(path);
  }
  compare(expected, actual, "settings");
  return issues;
}

// Preview only. Keep the active four-check baseline until a coordinated rollout.
export function nativeParityRules(
  policyId,
  releaseId,
  { sourceOnly = false } = {},
) {
  const rules = sourceOnly
    ? sourceRules(policyId, releaseId)
    : desiredRules(policyId, releaseId);
  const checks = rules.main.rules.find(
    (rule) => rule.type === "required_status_checks",
  ).parameters.required_status_checks;
  for (const context of ["parity-macos", "parity-windows"]) {
    checks.push({ context, integration_id: 15368 });
  }
  return rules;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const sourceOnly = args[0] === "--source-only";
  if (sourceOnly) args.shift();
  const native = args[0] === "--native-parity";
  if (native) args.shift();
  if (args.length !== 2) throw Error("Expected policy and release App IDs");
  const [policyId, releaseId] = args.map(Number);
  const render = sourceOnly ? sourceRules : desiredRules;
  const rules = native
    ? nativeParityRules(policyId, releaseId, { sourceOnly })
    : render(policyId, releaseId);
  console.log(JSON.stringify(rules, null, 2));
}
