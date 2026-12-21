import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { probe } from "./cla-identity-probe.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const repo = "dadasco/kubecmdr",
  base = "b".repeat(40),
  api = "https://api.github.com/repos/" + repo,
  issuer = "https://token.actions.githubusercontent.com";
function fixture(role, changes = {}, move = false) {
  const env = {
    GITHUB_JOB: role,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_REPOSITORY: repo,
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_ACTOR_ID: "152498",
    GITHUB_RUN_ID: "7",
    GITHUB_SHA: base,
    GH_TOKEN: "github",
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: "runner",
    ACTIONS_ID_TOKEN_REQUEST_URL:
      "https://pipelines.actions.githubusercontent.com/test?api-version=2",
  };
  let lookups = 0;
  const jobs = ["reader", "merge"].map((name, i) => ({
    name,
    id: i + 1,
    status: "in_progress",
    run_id: 7,
    head_sha: base,
    check_run_url: api + "/check-runs/" + (i + 1),
  }));
  const get = async (url, token) => {
    if (url === api + "/commits/main") {
      assert.equal(token, "github");
      return { sha: ++lookups > 1 && move ? "a".repeat(40) : base };
    }
    if (url === api + "/actions/runs/7/attempts/1/jobs") {
      assert.equal(token, "github");
      return { jobs, total_count: 2 };
    }
    if (url === issuer + "/.well-known/jwks") {
      assert.equal(token, undefined);
      return {
        keys: [
          {
            ...publicKey.export({ format: "jwk" }),
            kid: "fixture",
            use: "sig",
          },
        ],
      };
    }
    assert.equal(token, "runner");
    const aud = "urn:kubecmdr:cla:diagnostic:v1:7:" + role;
    assert.equal(url.searchParams.get("audience"), aud);
    const now = Math.floor(Date.now() / 1000);
    const environment = "cla-" + role;
    const payload = {
      iss: issuer,
      aud,
      environment,
      sub:
        "repo:dadasco@206176390/kubecmdr@1493706001:environment:" + environment,
      repository: repo,
      repository_id: "1493706001",
      repository_owner_id: "206176390",
      run_id: "7",
      actor_id: "152498",
      run_attempt: "1",
      check_run_id: role === "reader" ? "1" : "2",
      ref_type: "branch",
      ref: "refs/heads/main",
      event_name: "workflow_dispatch",
      runner_environment: "github-hosted",
      workflow_ref:
        repo + "/.github/workflows/cla-external.yml@refs/heads/main",
      workflow_sha: base,
      sha: base,
      iat: now,
      nbf: now,
      exp: now + 300,
      jti: "fixture",
      ...changes,
    };
    const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
    const data = enc({ alg: "RS256", kid: "fixture" }) + "." + enc(payload);
    return {
      value:
        data +
        "." +
        sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url"),
    };
  };
  return [env, role, get];
}
test("diagnostic verifies both signed identities without returning credentials", async () => {
  for (const role of ["reader", "merge"])
    assert.equal(await probe(...fixture(role)), undefined);
});
test("diagnostic rejects changed jobs, claim types, grants, expiry and main drift", async () => {
  for (const patch of [
    { check_run_id: "2" },
    { check_run_id: 1 },
    { workflow_sha: "c".repeat(40) },
    { aud: "urn:kubecmdr:cla:private-link:v1:7:reader" },
    { exp: 1 },
    { environment: "cla-merge" },
  ])
    await assert.rejects(probe(...fixture("reader", patch)));
  await assert.rejects(probe(...fixture("reader", {}, true)));
});
test("diagnostic refuses an unexpected endpoint and redacts provider errors", async () => {
  const args = fixture("merge");
  args[0].ACTIONS_ID_TOKEN_REQUEST_URL = "https://example.invalid/";
  await assert.rejects(probe(...args));
  await assert.rejects(
    probe(args[0], "merge", () => {
      throw Error("private data");
    }),
    { message: "CLA identity diagnostic unavailable" },
  );
});
test("an invalid signature stops the probe without disclosing the response", async () => {
  const [env, role, get] = fixture("reader");
  const phases = [];
  await assert.rejects(
    probe(
      env,
      role,
      async (url, token) => {
        const result = await get(url, token);
        if (result.value)
          result.value = result.value.split(".").slice(0, 2).join(".") + ".AA";
        return result;
      },
      (phase) => phases.push(phase),
    ),
  );
  assert.deepEqual(phases, ["signature"]);
});
