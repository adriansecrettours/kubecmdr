import { spawnSync } from "node:child_process";
import {
  desiredRules,
  nativeParityRules,
  sourceRules,
  drift,
  repositorySettings,
} from "./rules.mjs";

const environment = "environments/windows-signing";
const oidc = "actions/oidc/customization/sub";
const variables = [
  "AZURE_CLIENT_ID",
  "AZURE_TENANT_ID",
  "AZURE_SUBSCRIPTION_ID",
  "SIGNING_ENDPOINT",
  "SIGNING_ACCOUNT",
  "SIGNING_PROFILE",
  "WINDOWS_SIGNER_SUBJECT",
];

// Fail closed on repository replacement, transfers and custom claim formats.
export function federation(config) {
  if (
    config?.use_default !== true ||
    config.use_immutable_subject !== true ||
    config.sub_claim_prefix !== "repo:dadasco@206176390/kubecmdr@1493706001"
  )
    throw new Error(
      "Review the GitHub OIDC subject before configuring federation",
    );
  return {
    name: "kubecmdr-windows-signing",
    issuer: "https://token.actions.githubusercontent.com",
    subject: config.sub_claim_prefix + ":environment:windows-signing",
    audiences: ["api://AzureADTokenExchange"],
  };
}

class ApiError extends Error {}

function get(path, collection) {
  const url = "repos/dadasco/kubecmdr" + (path ? "/" + path : "");
  const args = ["api", "--hostname", "github.com", "--method", "GET", url];
  if (collection) args.push("--paginate", "--slurp");
  const result = spawnSync("gh", args, { encoding: "utf8", timeout: 30000 });
  if (result.status !== 0)
    throw new ApiError(
      result.stderr?.match(/HTTP \d{3}/)?.[0] ??
        "check gh authentication and access",
    );
  const data = JSON.parse(result.stdout);
  if (!collection) return data;
  return data.flatMap((page) => {
    const rows = collection === "rulesets" ? page : page[collection];
    if (!Array.isArray(rows)) throw new ApiError("unexpected page");
    return rows;
  });
}

function inspectProtections(read, policyId, releaseId, render = desiredRules) {
  const issues = [];
  function check(label, inspect) {
    try {
      inspect();
    } catch (error) {
      issues.push(
        label +
          " unavailable" +
          (error instanceof ApiError ? " (" + error.message + ")" : ""),
      );
    }
  }
  const expected =
    policyId === undefined && releaseId === undefined
      ? null
      : render(policyId, releaseId);
  if (!expected)
    issues.push(
      "Supply verified policy and release App IDs to compare protections",
    );
  check("Repository", () => {
    const repo = read("");
    if (
      repo.id !== 1493706001 ||
      repo.owner?.id !== 206176390 ||
      repo.default_branch !== "main"
    )
      issues.push("Verify repository identity and default branch");
    issues.push(...drift(repositorySettings, repo));
  });
  check("main", () => {
    if (read("branches/main").protected !== true)
      issues.push("main is unprotected");
  });
  check("rulesets", () => {
    const list = read("rulesets", "rulesets");
    if (!expected) return;
    if (list.length !== 3) issues.push("Review missing or additional rulesets");
    for (const rule of [expected.main, expected.creation, expected.immutable]) {
      const matches = list.filter((item) => item.name === rule.name);
      if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id)) {
        issues.push("Missing or ambiguous ruleset " + rule.name);
        continue;
      }
      check(rule.name, () => {
        const actual = read("rulesets/" + matches[0].id);
        for (const field of drift(rule, actual))
          issues.push(rule.name + " " + field);
      });
    }
  });
  return { issues, check };
}

export function inspectPublication(
  read,
  policyId,
  releaseId,
  {
    laptopOnly = false,
    checkWindowsSigning = false,
    nativeParity = false,
  } = {},
) {
  const { issues, check } = inspectProtections(
    read,
    policyId,
    releaseId,
    nativeParity
      ? (policy, release) =>
          nativeParityRules(policy, release, { sourceOnly: true })
      : sourceRules,
  );
  const env = "environments/openai-policy";
  check("OpenAI policy environment", () => {
    const environment = read(env);
    if (environment.can_admins_bypass !== false)
      issues.push("Disable administrator bypass for openai-policy");
    const policy = environment.deployment_branch_policy;
    const refs = read(env + "/deployment-branch-policies", "branch_policies");
    if (
      policy?.custom_branch_policies !== true ||
      policy.protected_branches !== false ||
      refs.length !== 1 ||
      refs[0].name !== "main" ||
      refs[0].type !== "branch"
    )
      issues.push("Restrict openai-policy to the main branch alone");
    const keys = read(env + "/secrets", "secrets");
    if (keys.length !== 1 || keys[0].name !== "POLICY_PRIVATE_KEY")
      issues.push("Require only the review App key in openai-policy");
    const vars = read(env + "/variables", "variables");
    if (
      !vars.some(
        (x) =>
          x.name === "POLICY_INSTALLATION_ID" && /^[1-9]\d*$/.test(x.value),
      )
    )
      issues.push("Verify the policy installation ID");
  });
  check("Repository review settings", () => {
    const variables = read("actions/variables", "variables");
    const inherited = read("actions/organization-variables", "variables");
    if (
      [...variables, ...inherited].some(
        (x) => x.name === "OPENAI_POLICY_ENABLED",
      ) ||
      inherited.some((x) =>
        ["OPENAI_REVIEW_ENABLED", "NATIVE_REVIEW_ENABLED"].includes(x.name),
      )
    )
      issues.push("Remove legacy or inherited review activation variables");
    if (
      !["OPENAI_REVIEW_ENABLED", "NATIVE_REVIEW_ENABLED"].every((name) =>
        variables.some((x) => x.name === name && x.value === "true"),
      )
    )
      issues.push("Native review policy is inactive");
    for (const scope of ["secrets", "organization-secrets"]) {
      if (
        read("actions/" + scope, "secrets").some((x) =>
          ["POLICY_PRIVATE_KEY", "OPENAI_API_KEY", "CODEX_API_KEY"].includes(
            x.name,
          ),
        )
      )
        issues.push("Remove broad policy key access");
    }
  });
  check("Packaging workflows", () => {
    const workflows = read("actions/workflows", "workflows");
    for (const file of [
      "openai-policy",
      "openai-signal",
      "quality",
      "dependencies",
    ]) {
      const expected = ".github/workflows/" + file + ".yml";
      const entries = workflows.filter((w) => w.path === expected);
      if (laptopOnly === true && file === "quality") {
        if (
          entries.length !== 1 ||
          entries[0].id !== 451626181 ||
          entries[0].state !== "disabled_manually"
        )
          issues.push(
            "Laptop-only mode requires manually disabled " +
              expected +
              " (451626181)",
          );
      } else if (entries.length !== 1 || entries[0].state !== "active")
        issues.push("Require active workflow " + expected);
    }
    for (const name of ["macos-dmg", "windows-exe", "versioned"]) {
      const path = ".github/workflows/" + name + ".yml";
      const matches = workflows.filter((item) => item.path === path);
      if (matches.length !== 1 || matches[0].state !== "disabled_manually")
        issues.push("Require " + path + " to be manually disabled");
    }
  });
  if (checkWindowsSigning) inspectWindowsSigning(read, issues, check);
  return issues;
}

export function inspectSetup(
  read,
  policyId,
  releaseId,
  { nativeParity = false } = {},
) {
  const { issues, check } = inspectProtections(
    read,
    policyId,
    releaseId,
    nativeParity ? nativeParityRules : desiredRules,
  );
  inspectWindowsSigning(read, issues, check);
  return issues;
}

function inspectWindowsSigning(read, issues, check) {
  check("GitHub OIDC subject", () => federation(read(oidc)));
  check("windows-signing", () => {
    const settings = read(environment);
    const policy = settings.deployment_branch_policy;
    if (settings.can_admins_bypass !== false)
      issues.push("Disable administrator bypass for windows-signing");
    const rules = settings.protection_rules.filter(
      (r) => r.type === "required_reviewers",
    );
    const approval = rules[0];
    if (
      rules.length !== 1 ||
      approval.prevent_self_review !== false ||
      !Array.isArray(approval.reviewers) ||
      approval.reviewers.length !== 1 ||
      approval.reviewers[0].type !== "User" ||
      approval.reviewers[0].reviewer.id !== 152498
    )
      issues.push(
        "Require only the maintainer to approve windows-signing, including own runs",
      );
    check("windows-signing secrets", () => {
      const keys = read(environment + "/secrets", "secrets");
      if (
        keys.length !== 1 ||
        keys[0].name !== "WINDOWS_RELEASE_DESKTOP_OAUTH_JSON"
      )
        issues.push(
          "Require only WINDOWS_RELEASE_DESKTOP_OAUTH_JSON in windows-signing",
        );
    });
    if (
      policy?.custom_branch_policies !== true ||
      policy.protected_branches !== false
    )
      issues.push("Require custom deployment restrictions for windows-signing");
    check("Deployment policies", () => {
      const refs = read(
        environment + "/deployment-branch-policies",
        "branch_policies",
      );
      if (refs.length !== 1 || refs[0].type !== "tag" || refs[0].name !== "v*")
        issues.push("Allow only v* tags for windows-signing");
    });
    check("Environment variables", () => {
      const entries = read(environment + "/variables", "variables");
      for (const name of variables) {
        const value = entries.find((entry) => entry.name === name)?.value;
        if (
          typeof value !== "string" ||
          !value.trim() ||
          (name === "SIGNING_ENDPOINT" &&
            !/^https:\/\/[a-z0-9-]+\.codesigning\.azure\.net\/?$/i.test(value))
        )
          issues.push("Missing or invalid " + name);
      }
    });
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === "--federation") {
      console.log(JSON.stringify(federation(get(oidc)), null, 2));
    } else {
      const sourceOnly = args[0] === "--source-only";
      if (sourceOnly) args.shift();
      const nativeParity = args[0] === "--native-parity";
      if (nativeParity) args.shift();
      const laptopOnly = sourceOnly && args[0] === "--laptop-only";
      if (laptopOnly) args.shift();
      const checkWindowsSigning =
        sourceOnly && args[0] === "--check-windows-signing";
      if (checkWindowsSigning) args.shift();
      if (
        args.length !== 0 &&
        (args.length !== 2 || !args.every((value) => /^[1-9]\d*$/.test(value)))
      )
        throw new Error(
          "Usage: node governance/release-setup.mjs [--source-only] [--native-parity] [--laptop-only] [--check-windows-signing] [POLICY_APP_ID RELEASE_APP_ID] or node governance/release-setup.mjs --federation",
        );
      const [policyId, releaseId] = args.map(Number);
      const issues = sourceOnly
        ? inspectPublication(get, policyId, releaseId, {
            nativeParity,
            laptopOnly,
            checkWindowsSigning,
          })
        : inspectSetup(get, policyId, releaseId, { nativeParity });
      for (const issue of issues) console.error("- " + issue);
      if (issues.length) process.exitCode = 1;
      else {
        if (checkWindowsSigning)
          console.log(
            "Windows signing GitHub settings match. Azure access and signing remain untested. Release tags are locked.",
          );
        console.log(
          laptopOnly
            ? "Source-only settings match laptop-only mode. Hosted external macOS builds are paused. Verify laptop coverage and live enforcement separately."
            : sourceOnly
              ? "Source-only GitHub settings match. Verify live enforcement and publication clearance separately."
              : "GitHub settings match. Verify App access, OpenAI review and Azure signing separately before release.",
        );
      }
    }
  } catch (error) {
    console.error(
      error instanceof SyntaxError ? "Invalid GitHub response" : error.message,
    );
    process.exitCode = 1;
  }
}
