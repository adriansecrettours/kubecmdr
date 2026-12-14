import test from "node:test";
import assert from "node:assert/strict";
import { desiredRules } from "./rules.mjs";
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
    [env]: {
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
  assert.deepEqual(source(10, 20), []);
  assert.ok(
    !paths.some((path) => path.startsWith("environments/") || path === sub),
  );
  assert.match(source().join(), /App IDs/);
  assert.match(source(20, 10).join(), /integration_id/);
  assert.throws(() => source(10, 10));
  for (const w of data["actions/workflows"]) {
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
