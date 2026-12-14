import { spawnSync } from "node:child_process";
import { desiredRules, drift, repositorySettings } from "./rules.mjs";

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

export function inspectSetup(read, policyId, releaseId) {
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
      : desiredRules(policyId, releaseId);
  if (!expected)
    issues.push(
      "Supply verified policy and release App IDs to compare protections",
    );
  check("Repository", () =>
    issues.push(...drift(repositorySettings, read(""))),
  );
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
  check("GitHub OIDC subject", () => federation(read(oidc)));
  check("windows-signing", () => {
    const policy = read(environment).deployment_branch_policy;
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
  return issues;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === "--federation") {
      console.log(JSON.stringify(federation(get(oidc)), null, 2));
    } else {
      if (
        args.length !== 0 &&
        (args.length !== 2 || !args.every((value) => /^[1-9]\d*$/.test(value)))
      )
        throw new Error(
          "Usage: node governance/release-setup.mjs [POLICY_APP_ID RELEASE_APP_ID | --federation]",
        );
      const issues = inspectSetup(get, ...args.map(Number));
      for (const issue of issues) console.error("- " + issue);
      if (issues.length) process.exitCode = 1;
      else
        console.log(
          "GitHub settings match. Verify App access, review service and Azure signing separately before release.",
        );
    }
  } catch (error) {
    console.error(
      error instanceof SyntaxError ? "Invalid GitHub response" : error.message,
    );
    process.exitCode = 1;
  }
}
