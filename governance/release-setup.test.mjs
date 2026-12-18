import test from "node:test";
import assert from "node:assert/strict";
import { desiredRules, nativeParityRules, sourceRules } from "./rules.mjs";
import {
  inspectPublication,
  inspectSetup,
  federation,
} from "./release-setup.mjs";

const prefix = "repo:dadasco@206176390/kubecmdr@1493706001";
const oidc = {
  use_default: true,
  use_immutable_subject: true,
  sub_claim_prefix: prefix,
};
const env = "environments/windows-signing";
const sub = "actions/oidc/customization/sub";

function fixture() {
  const { repository, ...rules } = desiredRules(10, 20);
  const names = [
    "AZURE_CLIENT_ID",
    "AZURE_TENANT_ID",
    "AZURE_SUBSCRIPTION_ID",
    "SIGNING_ENDPOINT",
    "SIGNING_ACCOUNT",
    "SIGNING_PROFILE",
    "WINDOWS_SIGNER_SUBJECT",
  ];
  const data = {
    "": {
      ...repository,
      id: 1493706001,
      owner: { id: 206176390 },
      default_branch: "main",
    },
    "branches/main": { protected: true },
    [sub]: oidc,
    rulesets: Object.values(rules).map(({ name }, i) => ({ name, id: i + 1 })),
    "rulesets/1": rules.main,
    "rulesets/2": rules.creation,
    "rulesets/3": rules.immutable,
    [env + "/secrets"]: [{ name: "WINDOWS_RELEASE_DESKTOP_OAUTH_JSON" }],
    [env]: {
      can_admins_bypass: false,
      protection_rules: [
        {
          type: "required_reviewers",
          prevent_self_review: false,
          reviewers: [{ type: "User", reviewer: { id: 152498 } }],
        },
      ],
      deployment_branch_policy: {
        protected_branches: false,
        custom_branch_policies: true,
      },
    },
    [env + "/deployment-branch-policies"]: [{ type: "tag", name: "v*" }],
    [env + "/variables"]: names.map((name) => ({
      name,
      value:
        name === "SIGNING_ENDPOINT"
          ? "https://eus.codesigning.azure.net"
          : "PRIVATE",
    })),
  };
  return {
    data,
    read(path) {
      if (!Object.hasOwn(data, path)) throw new Error("PRIVATE");
      return data[path];
    },
  };
}
test("Entra credential trusts only the pinned GitHub environment subject", () => {
  assert.deepEqual(federation(oidc), {
    name: "kubecmdr-windows-signing",
    issuer: "https://token.actions.githubusercontent.com",
    subject: prefix + ":environment:windows-signing",
    audiences: ["api://AzureADTokenExchange"],
  });
  for (const change of [
    { use_default: false },
    { use_immutable_subject: false },
    { sub_claim_prefix: undefined },
    { sub_claim_prefix: prefix + "0" },
  ])
    assert.throws(() => federation({ ...oidc, ...change }));
});
test("readback compares full rulesets and the expected App IDs", () => {
  const { data, read } = fixture();
  assert.deepEqual(inspectSetup(read, 10, 20), []);
  assert.match(inspectSetup(read, 20, 10).join(), /integration_id/);
  assert.throws(() => inspectSetup(read, 10, 10));
  delete data["rulesets/3"].bypass_actors;
  assert.match(inspectSetup(read, 10, 20).join(), /bypass_actors/);
});
test("Windows signing requires just the maintainer, manual approval even for own runs and only the Google Desktop client", () => {
  for (const mutate of [
    (e) => (e.can_admins_bypass = true),
    (e) => delete e.can_admins_bypass,
    (e) => (e.protection_rules = []),
    (e, r) => e.protection_rules.push(r),
    (e, r) => (r.prevent_self_review = true),
    (e, r) => delete r.prevent_self_review,
    (e, r) => r.reviewers.push(r.reviewers[0]),
    (e, r) => (r.reviewers[0].type = "Team"),
    (e, r) => r.reviewers[0].reviewer.id++,
    (e, r, data) => data[env + "/secrets"].push({ name: "PRIVATE" }),
    (e, r, data) => (data[env + "/secrets"] = []),
    (e, r, data) => (data[env + "/secrets"] = [{ name: "PRIVATE" }]),
    (e, r, data) => delete data[env + "/secrets"],
  ]) {
    const { data, read } = fixture();
    mutate(data[env], data[env].protection_rules[0], data);
    const issues = inspectSetup(read, 10, 20).join();
    assert.match(issues, /windows-signing/i);
    assert.doesNotMatch(issues, /PRIVATE/);
  }
});

test("reports independent blockers without app IDs or sensitive responses", () => {
  const { data, read } = fixture();
  data[""].delete_branch_on_merge = false;
  data["branches/main"].protected = false;
  delete data.rulesets;
  delete data[env];
  const issues = inspectSetup(read).join();
  for (const key of [
    "App IDs",
    "delete_branch_on_merge",
    "main",
    "rulesets",
    "windows-signing",
  ])
    assert.ok(issues.includes(key), issues);
  assert.doesNotMatch(issues, /PRIVATE/);
});
test("rejects extra refs, blank variables, invalid endpoints and unknown subjects", () => {
  const { data, read } = fixture();
  data[env + "/deployment-branch-policies"].push({
    type: "branch",
    name: "v*",
  });
  data[env + "/variables"][0].value = "   ";
  data[env + "/variables"][3].value = "https://PRIVATE";
  data[sub] = {};
  const issues = inspectSetup(read, 10, 20).join();
  for (const key of ["tag", "AZURE_CLIENT_ID", "SIGNING_ENDPOINT", "OIDC"])
    assert.ok(issues.includes(key), issues);
  assert.doesNotMatch(issues, /PRIVATE/);
});

test("source publication checks protection and packaging without reading signing settings", () => {
  const { data, read } = fixture();
  const paths = [];
  data["actions/workflows"] = ["macos-dmg", "windows-exe", "versioned"].map(
    (name) => ({
      path: ".github/workflows/" + name + ".yml",
      state: "disabled_manually",
    }),
  );
  const policyEnv = "environments/openai-policy";
  data[policyEnv] = {
    can_admins_bypass: false,
    deployment_branch_policy: {
      custom_branch_policies: true,
      protected_branches: false,
    },
  };
  data[policyEnv + "/deployment-branch-policies"] = [
    { type: "branch", name: "main" },
  ];
  data[policyEnv + "/secrets"] = [{ name: "POLICY_PRIVATE_KEY" }];
  data[policyEnv + "/variables"] = [
    { name: "POLICY_INSTALLATION_ID", value: "111" },
  ];
  data["actions/organization-variables"] = [];
  data["actions/variables"] = [
    { name: "OPENAI_REVIEW_ENABLED", value: "true" },
    { name: "NATIVE_REVIEW_ENABLED", value: "true" },
  ];
  data["actions/secrets"] = [];
  data["actions/organization-secrets"] = [];
  const packaging = [...data["actions/workflows"]];
  for (const name of [
    "openai-policy",
    "openai-signal",
    "quality",
    "dependencies",
  ])
    data["actions/workflows"].unshift({
      path: ".github/workflows/" + name + ".yml",
      state: "active",
    });
  delete data[sub];
  delete data[env];
  const source = (...ids) =>
    inspectPublication(
      (path) => {
        paths.push(path);
        return read(path);
      },
      ...ids,
    );
  assert.match(source(10, 20).join(), /Release tag creation.*bypass_actors/);
  data["rulesets/2"].bypass_actors = [];
  assert.deepEqual(source(10, 20), []);
  const preview = () => source(10, 20, { nativeParity: true });
  assert.match(preview().join(), /required_status_checks/);
  const proposed = nativeParityRules(10, 20, { sourceOnly: true });
  assert.deepEqual(proposed.creation, sourceRules(10, 20).creation);
  assert.deepEqual(proposed.immutable, sourceRules(10, 20).immutable);
  const baseline = data["rulesets/1"];
  data["rulesets/1"] = proposed.main;
  assert.deepEqual(preview(), []);
  data["rulesets/2"].bypass_actors = desiredRules(
    10,
    20,
  ).creation.bypass_actors;
  assert.match(preview().join(), /Release tag creation.*bypass_actors/);
  data["rulesets/2"].bypass_actors = [];
  data["rulesets/1"] = baseline;
  const rehearsal = () =>
    inspectPublication(read, 10, 20, {
      laptopOnly: true,
      checkWindowsSigning: true,
    });
  const laptop = () => source(10, 20, { laptopOnly: true });
  const workflows = data["actions/workflows"];
  const quality = workflows.find(
    (w) => w.path === ".github/workflows/quality.yml",
  );
  quality.id = 451626181;
  assert.match(laptop().join(), /quality.yml/);
  quality.state = "disabled_manually";
  assert.match(source(10, 20).join(), /Require active workflow .*quality.yml/);
  assert.deepEqual(laptop(), []);
  assert.match(rehearsal().join(), /OIDC.*windows-signing/);
  const signing = fixture().data;
  data[env] = signing[env];
  data[sub] = oidc;
  assert.deepEqual(rehearsal(), []);
  data["rulesets/2"].bypass_actors = signing["rulesets/2"].bypass_actors;
  assert.match(rehearsal().join(), /Release tag creation.*bypass_actors/);
  data["rulesets/2"].bypass_actors = [];
  delete data[sub];
  delete data[env];
  assert.match(
    source(undefined, undefined, { laptopOnly: true }).join(),
    /App IDs/,
  );
  for (const change of [
    { state: "disabled_inactivity" },
    { id: 42 },
    { path: "unexpected" },
  ]) {
    const original = { ...quality };
    Object.assign(quality, change);
    assert.match(laptop().join(), /quality.yml/);
    Object.assign(quality, original);
  }
  workflows.push({ ...quality });
  assert.match(laptop().join(), /quality.yml/);
  workflows.pop();
  for (const workflow of workflows.filter((w) => w !== quality)) {
    const state = workflow.state;
    workflow.state = state === "active" ? "disabled_manually" : "active";
    assert.ok(laptop().join().includes(workflow.path));
    workflow.state = state;
  }
  data["rulesets/1"].bypass_actors.push({ actor_type: "OrganizationAdmin" });
  assert.match(laptop().join(), /bypass_actors/);
  data["rulesets/1"].bypass_actors.pop();
  quality.state = "active";

  for (const scope of ["actions/variables", "actions/organization-variables"]) {
    data[scope].push({ name: "OPENAI_POLICY_ENABLED", value: "true" });
    assert.match(source(10, 20).join(), /legacy/);
    data[scope].pop();
  }
  for (const unsafe of [true, undefined]) {
    data[policyEnv].can_admins_bypass = unsafe;
    assert.match(source(10, 20).join(), /administrator bypass/);
  }
  data[policyEnv].can_admins_bypass = false;
  const key = data[policyEnv + "/secrets"].pop();
  assert.match(source(10, 20).join(), /review App key/);
  data[policyEnv + "/secrets"].push(key, { name: "OPENAI_API_KEY" });
  assert.match(source(10, 20).join(), /review App key/);
  data[policyEnv + "/secrets"].pop();
  data["actions/organization-secrets"].push(key);
  assert.match(source(10, 20).join(), /broad policy/);
  data["actions/organization-secrets"].pop();
  assert.ok(
    !paths.some(
      (path) => path.startsWith("environments/windows-signing") || path === sub,
    ),
  );
  assert.match(source().join(), /App IDs/);
  assert.match(source(20, 10).join(), /integration_id/);
  assert.throws(() => source(10, 10));
  data[policyEnv + "/deployment-branch-policies"].push({
    type: "tag",
    name: "main",
  });
  data["actions/secrets"].push({ name: "POLICY_PRIVATE_KEY" });
  data["actions/variables"][0].value = "false";
  data["actions/workflows"][0].state = "disabled_manually";
  const drift = source(10, 20).join();
  for (const marker of [
    "inactive",
    "main branch",
    "broad policy",
    "active workflow",
  ])
    assert.ok(drift.includes(marker), drift);
  data[policyEnv + "/deployment-branch-policies"].pop();
  data["actions/secrets"].pop();
  data["actions/variables"][0].value = "true";
  data["actions/workflows"][0].state = "active";
  for (const w of packaging) {
    w.state = "active";
    assert.match(source(10, 20).join(), /disabled/);
    w.state = "disabled_manually";
  }
  data["actions/workflows"].pop();
  assert.match(source(10, 20).join(), /versioned/);
  delete data["actions/workflows"];
  assert.match(source(10, 20).join(), /unavailable/);
  assert.match(inspectSetup(read, 10, 20).join(), /OIDC.*windows-signing/);
});

test("source publication rejects missing policy checks and bypasses", () => {
  const { data, read } = fixture();
  data["actions/workflows"] = [];
  data["rulesets/1"].bypass_actors.push({ actor_type: "OrganizationAdmin" });
  data["rulesets/1"].rules = data["rulesets/1"].rules.filter(
    (r) => r.type !== "required_status_checks",
  );
  const issues = inspectPublication(read, 10, 20).join();
  assert.match(issues, /bypass_actors/);
  assert.match(issues, /Protected main settings\.rules/);
});

test("source publication checks the repository independently of signing claims", () => {
  for (const change of [
    { id: 1 },
    { owner: { id: 2 } },
    { default_branch: "other" },
  ]) {
    const { read, data } = fixture();
    Object.assign(data[""], change);
    assert.match(
      inspectPublication(read, 10, 20).join(),
      /repository identity/,
    );
  }
});

test("native preview adds only two Actions checks and detects missing or misbound checks", () => {
  const { data, read } = fixture();
  const preview = () => inspectSetup(read, 10, 20, { nativeParity: true });
  assert.match(preview().join(), /required_status_checks/);
  const proposal = nativeParityRules(10, 20);
  const expected = desiredRules(10, 20);
  expected.main.rules
    .find((r) => r.type === "required_status_checks")
    .parameters.required_status_checks.push(
      { context: "parity-macos", integration_id: 15368 },
      { context: "parity-windows", integration_id: 15368 },
    );
  assert.deepEqual(proposal, expected);
  data["rulesets/1"] = proposal.main;
  assert.deepEqual(preview(), []);
  assert.match(inspectSetup(read, 10, 20).join(), /required_status_checks/);
  const checks = proposal.main.rules.find(
    (r) => r.type === "required_status_checks",
  ).parameters.required_status_checks;
  checks.at(-1).integration_id = 10;
  assert.match(preview().join(), /integration_id/);
  checks.pop();
  assert.match(preview().join(), /required_status_checks/);
});
