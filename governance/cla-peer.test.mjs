import test from "node:test";
import assert from "node:assert/strict";
import { githubPeers, rehearsalPeers } from "./cla-peer.mjs";

// Exercise policy after verification. The injected test double never accepts
// real credentials, reads the network or tests the provider's signature.
function fixture(live = false) {
  const scope = {
    base: "a".repeat(40),
    run: "321",
    reader: "4",
    ...(live ? { intake: "6" } : {}),
    merge: "5",
    expiresAt: Date.now() + 45000,
  };
  const reservations = new Set();
  const runtime = {
    createRemoteJWKSet(url) {
      assert.equal(
        url.href,
        "https://token.actions.githubusercontent.com/.well-known/jwks",
      );
      return "fixed";
    },
    async jwtVerify(token, keys, options) {
      assert.equal(token, "synthetic");
      assert.equal(keys, "fixed");
      assert.deepEqual(options.algorithms, ["RS256"]);
      assert.equal(
        options.issuer,
        "https://token.actions.githubusercontent.com",
      );
      assert.equal(options.maxTokenAge, 60);
      assert.deepEqual(options.requiredClaims, ["iat", "nbf", "exp", "jti"]);
      const role = options.audience.split(":").at(-1);
      assert.equal(
        options.audience,
        (live
          ? "urn:kubecmdr:cla:coordinate:v1:321:"
          : "urn:kubecmdr:cla:private-link:v1:321:") + role,
      );
      assert.equal(
        options.subject,
        "repo:dadasco@206176390/kubecmdr@1493706001:environment:cla-" + role,
      );
      const now = Math.floor(Date.now() / 1000);
      return {
        protectedHeader: { kid: "test", alg: "RS256" },
        payload: {
          iat: now,
          nbf: now - 5,
          exp: now + 300,
          jti: "synthetic",
          aud: options.audience,
          environment: "cla-" + role,
          repository: "dadasco/kubecmdr",
          repository_id: "1493706001",
          repository_owner_id: "206176390",
          actor_id: "152498",
          run_id: "321",
          run_attempt: "1",
          check_run_id: scope[role],
          runner_environment: "github-hosted",
          event_name: "workflow_dispatch",
          ref: "refs/heads/main",
          ref_type: "branch",
          sha: scope.base,
          workflow_sha: scope.base,
          workflow_ref: live
            ? "dadasco/kubecmdr/.github/workflows/cla-coordinate.yml@refs/heads/main"
            : "dadasco/kubecmdr/.github/workflows/cla-external.yml@refs/heads/main",
        },
      };
    },
  };
  const consume = async (run, role, until) => {
    assert.equal(until, scope.expiresAt);
    const key = run + "/" + role;
    if (reservations.has(key)) return false;
    reservations.add(key);
    return true;
  };
  return { runtime, scope, reservations, consume };
}
test("reserve the two approved jobs once across parallel peer verifiers", async () => {
  const { runtime, scope, consume, reservations } = fixture();
  for (const role of ["reader", "merge"]) {
    const claim = () => githubPeers(runtime, consume)("synthetic", scope, role);
    const results = await Promise.allSettled([claim(), claim()]);
    assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
    assert.deepEqual(results.find((x) => x.status === "fulfilled").value, {
      role,
      run: scope.run,
      expiresAt: scope.expiresAt,
    });
    await assert.rejects(claim());
  }
  assert.equal(reservations.size, 2);
});
test("reject peer drift before any reservation and hide token or ledger errors", async () => {
  const { runtime, scope, consume, reservations } = fixture();
  const unavailable = { message: "CLA peer unavailable" };
  for (const patch of [
    { environment: "cla-merge" },
    { actor_id: "1" },
    { run_attempt: "2" },
    { run_id: "444" },
    { repository_id: "1" },
    { repository_owner_id: "2" },
    { sha: "c".repeat(40) },
    { workflow_sha: "c".repeat(40) },
    { workflow_ref: "other" },
    { event_name: "pull_request" },
    { runner_environment: "self-hosted" },
    { check_run_id: "5" },
    { jti: "" },
    { exp: 1 },
    { iat: Date.now() },
    { ref: "refs/tags/main" },
    { aud: ["other"] },
  ]) {
    const verifier = githubPeers(
      {
        ...runtime,
        async jwtVerify(...args) {
          const checked = await runtime.jwtVerify(...args);
          Object.assign(checked.payload, patch);
          return checked;
        },
      },
      consume,
    );
    await assert.rejects(verifier("synthetic", scope, "reader"), unavailable);
  }
  for (const change of [
    { reader: "5" },
    { run: "00321" },
    { expiresAt: Date.now() - 1 },
    { expiresAt: Date.now() + 120000 },
  ]) {
    await assert.rejects(
      githubPeers(runtime, consume)(
        "synthetic",
        { ...scope, ...change },
        "reader",
      ),
      unavailable,
    );
  }
  const fail = async () => {
    throw Error("private diagnostic");
  };
  await assert.rejects(
    githubPeers({ ...runtime, jwtVerify: fail }, consume)(
      "synthetic",
      scope,
      "reader",
    ),
    unavailable,
  );
  await assert.rejects(
    githubPeers(runtime, fail)("synthetic", scope, "reader"),
    unavailable,
  );
  assert.equal(reservations.size, 0);
});

test("bind exactly two ordered exchanges to the authenticated pair", async () => {
  const { connectPeers } = await import("./cla-peer.mjs");
  const { runtime, scope, consume } = fixture();
  const auth = githubPeers(runtime, consume);
  const merge = { token: "synthetic" };
  const seen = [];
  const reader = {
    token: "synthetic",
    async request(value) {
      seen.push(value);
      return value + "." + Buffer.alloc(64).toString("base64url");
    },
  };
  const exchange = await connectPeers(auth, scope, reader, merge);
  const first = exchange("a".repeat(64));
  await assert.rejects(exchange("b".repeat(64)));
  await first;
  await exchange("b".repeat(64));
  await assert.rejects(exchange("c".repeat(64)));
  await assert.rejects(connectPeers(auth, scope, reader, merge));
  assert.deepEqual(seen, ["a".repeat(64), "b".repeat(64)]);
});
test("failed pairing, invalid frames and lost responses stop delivery", async () => {
  const { connectPeers } = await import("./cla-peer.mjs");
  for (const fault of ["auth", "request", "response", "lost", "repeat"]) {
    const { runtime, scope, consume } = fixture();
    const auth = githubPeers(runtime, consume);
    const merge = { token: fault === "auth" ? "wrong" : "synthetic" };
    let calls = 0;
    const reader = {
      token: "synthetic",
      async request(value) {
        calls++;
        if (fault === "lost") throw Error("private diagnostic");
        return (
          (fault === "response" ? "b".repeat(64) : value) +
          "." +
          Buffer.alloc(64).toString("base64url")
        );
      },
    };
    const pair = connectPeers(auth, scope, reader, merge);
    const error = { message: "CLA peer unavailable" };
    if (fault === "auth") await assert.rejects(pair, error);
    else {
      const exchange = await pair;
      if (fault === "repeat") await exchange("a".repeat(64));
      await assert.rejects(
        exchange(fault === "request" ? "extra" : "a".repeat(64)),
        error,
      );
      await assert.rejects(exchange("b".repeat(64)), error);
    }
    assert.equal(calls, ["auth", "request"].includes(fault) ? 0 : 1);
  }
});

test("synthetic peers have a separate workflow, audience and environment", async () => {
  const { runtime, scope, consume, reservations } = fixture();
  const lab = {
    ...runtime,
    async jwtVerify(token, keys, options) {
      const role = options.audience.split(":").at(-1);
      assert.equal(
        options.audience,
        "urn:kubecmdr:cla:relay-lab:v1:321:" + role,
      );
      assert.equal(
        options.subject,
        "repo:dadasco@206176390/kubecmdr@1493706001:environment:cla-rehearsal",
      );
      const result = await runtime.jwtVerify(token, keys, {
        ...options,
        audience: options.audience.replace("relay-lab", "private-link"),
        subject: options.subject.replace("rehearsal", role),
      });
      result.payload.aud = options.audience;
      result.payload.environment = "cla-rehearsal";
      result.payload.workflow_ref = result.payload.workflow_ref.replace(
        "cla-external",
        "cla-relay-test",
      );
      return result;
    },
  };
  const data = await lab.jwtVerify("synthetic", "fixed", {
    algorithms: ["RS256"],
    issuer: "https://token.actions.githubusercontent.com",
    maxTokenAge: 60,
    requiredClaims: ["iat", "nbf", "exp", "jti"],
    audience: "urn:kubecmdr:cla:relay-lab:v1:321:reader",
    subject:
      "repo:dadasco@206176390/kubecmdr@1493706001:environment:cla-rehearsal",
  });
  const replay = { ...runtime, jwtVerify: async () => data };
  await assert.rejects(
    githubPeers(replay, consume)("synthetic", scope, "reader"),
  );
  await assert.rejects(
    rehearsalPeers(replay, consume)("synthetic", scope, "merge"),
  );
  assert.equal(reservations.size, 0);
  for (const role of ["reader", "merge"])
    await rehearsalPeers(lab, consume)("synthetic", scope, role);
  assert.equal(reservations.size, 2);
});

test("three different coordinator jobs reserve once and cannot use lab or diagnostic credentials", async () => {
  const { scope, runtime, consume } = fixture(true);
  for (const role of ["reader", "merge", "intake"]) {
    const auth = githubPeers(runtime, consume);
    await assert.rejects(
      rehearsalPeers(runtime, consume)("synthetic", scope, role),
    );
    await assert.rejects(
      auth("synthetic", { ...scope, intake: scope.reader }, role),
    );
    await assert.rejects(
      githubPeers(fixture().runtime, consume)("synthetic", scope, role),
    );
    await auth("synthetic", scope, role);
    await assert.rejects(auth("synthetic", scope, role));
  }
});
