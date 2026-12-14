import test from "node:test";
import assert from "node:assert/strict";
import { desiredRules } from "./rules.mjs";
import { inspectSetup, federation } from "./release-setup.mjs";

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
    "": repository,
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
