import { controller, names } from "./laptop.mjs";
import { isDeepStrictEqual } from "node:util";
import { suspendAuthorizations } from "./cla-order.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { commentFixture, externalApproved } from "./fixtures.mjs";
import {
  rehearseIntegration,
  integrationCoverage,
  integrationProvenance,
} from "./cla-integration.mjs";

function example() {
  const baseSha = "a".repeat(40),
    headSha = "b".repeat(40),
    tree = "d".repeat(40);
  const source = {
    repoId: 1493706001,
    sourceRepoId: 10,
    prNumber: 1,
    baseSha,
    headSha,
  };
  const target = {
    ...source,
    sourceRepoId: source.repoId,
    prNumber: 2,
    headSha: "c".repeat(40),
  };
  return {
    source,
    target,
    main: baseSha,
    sourceTree: tree,
    sourceAuthor: 41,
    targetAuthor: 152498,
    targetBranch: "cla-integration/1",
    sourceOpen: true,
    targetOpen: true,
    contributors: new Set([41, 42]),
    approval: {
      ...source,
      state: "APPROVED",
      reviewerId: 152498,
      dismissed: false,
      expiresAt: 300,
    },
    sourceComparison: { status: "ahead", mergeBase: baseSha },
    request: {
      sha: target.headSha,
      tree,
      parents: ["e".repeat(40)],
      signerId: 152498,
      verified: true,
      authorId: 152498,
      committerId: 152498,
      message:
        "Request review\n\nReview-Impact: internal\nReview-Docs: Guide updated\nReview-OpenAI: native\nReview-Request: 2",
    },
    wrapper: {
      sha: "e".repeat(40),
      tree,
      parents: [baseSha, headSha],
      signerId: 152498,
      verified: true,
      message: "Integrate external PR #1 from repository 10 at " + headSha,
      authorId: 152498,
      committerId: 152498,
    },
  };
}
test("bind separate source and integration revisions without losing participants", () => {
  const data = example();
  assert.deepEqual(integrationProvenance(data, 200), {
    source: data.source,
    target: data.target,
    contributors: [41, 42],
  });
});
test("reject changed trees, lost ancestry, ambiguous authorship and stale approvals", () => {
  for (const change of [
    (d) => d.request.parents.push(d.main),
    (d) => (d.request.parents[0] = d.source.headSha),
    (d) => (d.request.sha = d.main),
    (d) => (d.request.tree = d.main),
    (d) => (d.request.verified = false),
    (d) => (d.request.signerId = 42),
    (d) => (d.request.message += "\nReview-Request: 1"),
    (d) => (d.request.message += "\nCo-authored-by: other"),
    (d) => (d.request.message = d.request.message.replace("native", "allow")),
    (d) =>
      (d.request.message = d.request.message.replace(
        "Request: 2",
        "Request: 1",
      )),
    (d) => (d.sourceAuthor = 99),
    (d) => (d.targetAuthor = 41),
    (d) => d.contributors.delete(41),
    (d) => (d.wrapper.tree = d.main),
    (d) => d.wrapper.parents.reverse(),
    (d) => d.wrapper.parents.pop(),
    (d) => d.wrapper.parents.push(d.main),
    (d) => (d.wrapper.sha = d.main),
    (d) => (d.wrapper.verified = false),
    (d) => (d.wrapper.signerId = 42),
    (d) => (d.wrapper.authorId = 42),
    (d) => (d.wrapper.committerId = 42),
    (d) => (d.wrapper.message += "\nReview-OpenAI: native"),
    (d) => (d.source.prNumber = 3),
    (d) => (d.target.prNumber = d.source.prNumber),
    (d) => (d.source.sourceRepoId = d.target.repoId),
    (d) => (d.target.sourceRepoId = 10),
    (d) => (d.main = d.source.headSha),
    (d) => (d.target.baseSha = d.target.headSha),
    (d) => (d.sourceComparison.status = "diverged"),
    (d) => (d.sourceComparison.mergeBase = d.source.headSha),
    (d) => d.contributors.add(152498),
    (d) => d.contributors.clear(),
    (d) => d.contributors.add(null),
    (d) => (d.approval.headSha = d.target.headSha),
    (d) => (d.approval.reviewerId = 42),
    (d) => (d.approval.dismissed = true),
    (d) => (d.approval.expiresAt = 200),
    (d) => (d.approval.state = "COMMENTED"),
    (d) => (d.sourceOpen = false),
    (d) => (d.targetOpen = false),
  ]) {
    const data = example();
    change(data);
    assert.throws(() => integrationProvenance(data, 200), String(change));
  }
});

function rehearsal() {
  const data = example();
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const clock = externalApproved.now;
  data.approval.expiresAt = clock + 30000;
  data.owners = new Map([
    [41, null],
    [42, null],
  ]);
  const io = {
    read: async () => structuredClone(data),
    provider: {
      publicKey,
      agreement: externalApproved.cla.revision,
      effectiveAt: clock - 2000,
      now: () => clock,
      readComment(id, revision) {
        const evidence = commentFixture(id, revision);
        for (const row of Object.values(evidence))
          row.repoId = data.source.repoId;
        return evidence;
      },
      async request({ nonce, domain }) {
        const receipts = [41, 42].map((id) => {
          const row = {
            ...externalApproved.cla.receipts[0],
            ...data.source,
            id,
            commentId: 100 + id,
            acceptancePR: 8,
          };
          delete row.verified;
          return row;
        });
        io.change(receipts);
        const payload = JSON.stringify({
          nonce,
          domain,
          issuedAt: clock,
          receipts,
        });
        return {
          payload,
          signature: sign(null, Buffer.from(payload), privateKey),
        };
      },
    },
    change: () => {},
  };
  return { data, io };
}
test("challenge the source twice and bind coverage to one integration", async () => {
  const { data, io } = rehearsal();
  let count = 0;
  io.change = () => {
    count++;
  };
  const result = await integrationCoverage(io);
  assert.equal(count, 2);
  assert.deepEqual(result, {
    source: data.source,
    target: data.target,
    contributors: [41, 42],
  });
});
test("block withdrawal, missing participants, ownership changes and movement during the check", async () => {
  for (const change of [
    (data, rows) => rows.pop(),
    (data, rows) => (rows[0].expiresAt -= 1),
    (data, rows) => (rows[0].revoked = true),
    (data, rows) => (rows[0].headSha = data.target.headSha),
    (data) => (data.targetOpen = false),
    (data) => (data.approval.dismissed = true),
    (data) => data.owners.set(42, 123),
    (data) => data.owners.delete(41),
    (data) => (data.sourceAuthor = 42),
    (data) => (data.main = data.source.headSha),
  ]) {
    const { data, io } = rehearsal();
    let n = 0;
    io.change = (rows) => {
      if (++n === 2) change(data, rows);
    };
    await assert.rejects(
      integrationCoverage(io),
      /Integration coverage unavailable/,
    );
    assert.equal(n, 2);
  }
});

function ordering() {
  const { io, data } = rehearsal();
  const binding = "e".repeat(64);
  const tip = "f".repeat(40);
  const checks = [
    "kubecmdr-policy",
    "laptop/docs-release",
    "laptop/unit-tests",
    "laptop/dependencies",
    "parity-macos",
    "parity-windows",
  ].map((name, i) => ({
    ...data.target,
    name,
    issuer: i < 4 ? 6214250 : 15368,
    verified: true,
    conclusion: "success",
    id: i + 1,
  }));
  const evidence = {
    guest: names.map((name) => ({
      ...data.target,
      name,
      controller,
      external: true,
      verified: true,
      conclusion: "success",
      runId: 4,
      jobId: 5,
    })),
    binding,
    tip,
    checks,
    expiresAt: externalApproved.now + 10000,
  };
  let row = { binding, status: "open", decision: null };
  const store = {
    read: async () => structuredClone(row),
    async replace(old, next) {
      if (!isDeepStrictEqual(row, old)) return false;
      row = structuredClone(next);
      return true;
    },
  };
  return {
    io: { ...io, store, control: async () => structuredClone(evidence) },
    evidence,
    data,
  };
}
test("consumption binds both PRs and suspension preserves the one decision", async () => {
  const { io } = ordering();
  await rehearseIntegration(io);
  const row = await io.store.read();
  assert.equal(row.status, "consumed");
  await suspendAuthorizations(io.store);
  assert.deepEqual(await io.store.read(), { ...row, status: "suspended" });
  await assert.rejects(rehearseIntegration(io));
});
test("withdrawal wins before conditional consumption even after a clean check", async () => {
  const { io } = ordering();
  const replace = io.store.replace;
  io.store.replace = async (old, next) => {
    if (next.status === "consumed") await suspendAuthorizations(io.store);
    return replace(old, next);
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).decision, null);
});
test("uncertain consumption never replays", async () => {
  const { io } = ordering();
  const replace = io.store.replace;
  io.store.replace = async (...args) => {
    await replace(...args);
    throw Error();
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).status, "consumed");
  await assert.rejects(rehearseIntegration(io));
});
test("reject missing or stale checks, changed PR evidence, expired or changed windows", async () => {
  for (const change of [
    (e) => e.checks.pop(),
    (e) => (e.checks[1].issuer = 15368),
    (e) => (e.checks[1].name = e.checks[0].name),
    (e) => (e.checks[5].verified = false),
    (e) => (e.checks[0].conclusion = "skipped"),
    (e, d) => (e.checks[0].headSha = d.source.headSha),
    (e) => (e.expiresAt = externalApproved.now),
    (e) => (e.tip = "1".repeat(40)),
    (e) => (e.binding = "1".repeat(64)),
    (e, d) => d.target.prNumber++,
    (e, d) => (d.approval.dismissed = true),
  ]) {
    const { io, evidence, data } = ordering();
    let n = 0;
    const original = io.read;
    io.read = async () => {
      if (++n === 2) change(evidence, data);
      return original();
    };
    await assert.rejects(rehearseIntegration(io));
    assert.equal((await io.store.read()).status, "open");
  }
});
test("an edit while reading final controls blocks authorization", async () => {
  const { io, data } = ordering();
  const control = io.control;
  let reads = 0;
  io.control = async () => {
    if (++reads === 2) data.sourceOpen = false;
    return control();
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).status, "open");
});
test("movement during the write leaves the slot consumed and prevents a handoff", async () => {
  const { io, data } = ordering();
  const replace = io.store.replace;
  io.store.replace = async (...args) => {
    data.targetOpen = false;
    return replace(...args);
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal((await io.store.read()).status, "consumed");
});
test("an integration requires matching guest evidence even with all six checks green", async () => {
  for (const change of [
    (d, e) => (d.targetBranch = "main"),
    (d, e) => (d.targetBranch = "cla-integration/23"),
    (d, e) => delete e.guest,
    (d, e) => e.guest.pop(),
    (d, e) => (e.guest[0].external = false),
    (d, e) => (e.guest[0].controller = "0".repeat(64)),
    (d, e) => e.guest[1].runId++,
    (d, e) => e.guest[2].jobId++,
    (d, e) => (e.guest[1].headSha = d.source.headSha),
    (d, e) => (e.guest[0].name = e.guest[2].name),
    (d, e) => (e.guest[2].conclusion = "skipped"),
  ]) {
    const { data, evidence, io } = ordering();
    change(data, evidence);
    await assert.rejects(rehearseIntegration(io));
    assert.equal((await io.store.read()).status, "open");
  }
});

test("the protected handoff orders withdrawal, consumes once and never retries an uncertain merge", async () => {
  const { mergeWithApp } = await import("./cla-merge-access.mjs");
  const { sealSession } = await import("./cla-order-session.mjs");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const { authorityPreview } = await import("./cla-merge-audit.mjs");
  const { readFile, writeFile } = await import("node:fs/promises");
  for (const scenario of [
    "scope",
    "otherDecision",
    "grant",
    "revoke",
    "success",
    "wrongTree",
    "wrongActor",
    "lag",
    "missingAudit",
    "lateWithdrawal",
    "failedRule",
    "withdraw",
    "suspended",
    "race",
    "unknown",
    "lost",
    "drift",
    "bypass",
    "wrong",
    "denied",
    "stale",
  ]) {
    const { io, evidence, data } = ordering();
    const ids = {
      main: 29527607,
      authority: 5,
      bot: 371003947,
      merger: 6296080,
      policy: 6214250,
      release: 6214253,
    };
    const plan = authorityPreview(ids);
    for (const key of ["main", "authority"])
      Object.assign(plan[key], {
        id: ids[key],
        source_type: "Repository",
        source: "dadasco/kubecmdr",
      });
    let reads = 0;
    io.rules = async () => {
      if (scenario === "bypass")
        plan.main.bypass_actors = plan.authority.bypass_actors;
      if (scenario === "drift" && ++reads === 3)
        plan.authority.enforcement = "disabled";
      return structuredClone(plan);
    };
    const env = {
      R2_ACCOUNT_ID: "a".repeat(32),
      CLA_MERGE_APP_KEY: privateKey,
      CLA_HANDOFF_KEY: "d".repeat(64),
      GITHUB_RUN_ID: "125",
      GITHUB_RUN_ATTEMPT: "1",
      CLA_EXPECTED_DECISION: (
        await import("./cla-order.mjs")
      ).integrationDecision({
        source: data.source,
        scope: data.target,
        agreement: io.provider.agreement,
        tip: evidence.tip,
        binding:
          scenario === "otherDecision" ? "c".repeat(64) : evidence.binding,
      }),
    };
    env.CLA_SEALED_SESSION = sealSession(
      {
        ...env,
        CLA_MERGE_APP_KEY: undefined,
        R2_ACCESS_KEY_ID: "b".repeat(32),
        R2_SECRET_ACCESS_KEY: "c".repeat(64),
      },
      env.CLA_EXPECTED_DECISION,
    );
    let row = {
      binding: evidence.binding,
      status: scenario === "suspended" ? "suspended" : "open",
      decision: null,
    };
    let writes = 0,
      puts = 0;
    const run = async (cmd, args, options) => {
      const arg = (k) => args[args.indexOf(k) + 1];
      assert.equal(cmd, "aws");
      assert.equal(options.env.AWS_MAX_ATTEMPTS, "1");
      assert.ok(options.env.AWS_SESSION_TOKEN);
      assert.notEqual(options.env.AWS_SECRET_ACCESS_KEY, "c".repeat(64));
      assert.equal(arg("--key"), "v1/order/current");
      assert.equal(arg("--bucket"), "kubecmdr-cla");
      const tag = '"' + (writes ? "f" : "a").repeat(32) + '"';
      if (args[1] === "get-object") {
        await writeFile(args.at(-1), JSON.stringify(row));
        return { stdout: JSON.stringify({ ETag: tag }) };
      }
      assert.equal(args[1], "put-object");
      assert.equal(arg("--if-match"), tag);
      assert.equal(row.status, "open");
      writes++;
      if (scenario === "withdraw") {
        row.status = "suspended";
        throw { code: 254, stderr: '{"Code":"PreconditionFailed"}' };
      }
      row = JSON.parse(await readFile(arg("--body"), "utf8"));
      assert.equal(row.status, "consumed");
      assert.match(row.decision, /^[0-9a-f]{64}$/);
      if (scenario === "unknown") throw Error("lost write response");
      if (scenario === "race") row.status = "suspended";
      if (scenario === "stale") data.sourceOpen = false;
      return { stdout: JSON.stringify({ ETag: '"' + "f".repeat(32) + '"' }) };
    };
    const sha = "9".repeat(40);
    let revoked = 0;
    const send = async (url, o) => {
      const owner = { id: 206176390 };
      const permissions = {
        contents: "write",
        pull_requests: "read",
        metadata: "read",
      };
      const app = { permissions, events: [] };
      const path = new URL(url).pathname;
      if (path === "/app")
        return Response.json({
          ...app,
          id: 6296080,
          owner,
          slug: "kubecmdr-cla-merge",
        });
      if (path === "/app/installations")
        return Response.json([
          {
            ...app,
            id: 194794312,
            app_id: 6296080,
            target_type: "Organization",
            account: owner,
            repository_selection: "selected",
            suspended_at: null,
          },
        ]);
      if (path === "/app/installations/194794312/access_tokens") {
        if (JSON.parse(o.body).permissions.contents === "read") {
          const read = { ...permissions, contents: "read" };
          assert.deepEqual(JSON.parse(o.body), { permissions: read });
          return Response.json({ token: "test", permissions: read });
        }
        assert.deepEqual(JSON.parse(o.body), {
          repository_ids: [1493706001],
          permissions,
        });
        return Response.json({
          token: "test",
          permissions,
          repositories: [
            {
              owner,
              id: scenario === "grant" ? 1 : 1493706001,
              full_name: "dadasco/kubecmdr",
              archived: false,
              fork: false,
            },
          ],
        });
      }
      assert.equal(o.headers.Authorization, "Bearer test");
      if (path === "/installation/token") {
        assert.equal(o.method, "DELETE");
        revoked++;
        return new Response(null, {
          status: scenario === "revoke" && revoked % 2 === 0 ? 403 : 204,
        });
      }
      if (o.method === "GET") {
        assert.equal(url, "https://api.github.com/installation/repositories");
        return Response.json({
          total_count: scenario === "scope" ? 2 : 1,
          repositories: [
            {
              id: 1493706001,
              full_name: "dadasco/kubecmdr",
              owner: { id: 206176390 },
              fork: false,
              archived: false,
            },
          ],
        });
      }
      puts++;
      assert.equal(
        url,
        "https://api.github.com/repos/dadasco/kubecmdr/pulls/2/merge",
      );
      assert.equal(o.method, "PUT");
      assert.equal(o.redirect, "error");
      assert.deepEqual(JSON.parse(o.body), {
        sha: data.target.headSha,
        merge_method: "merge",
      });
      assert.equal(row.status, "consumed");
      if (scenario === "lost") throw Error("unknown outcome");
      return Response.json(
        { merged: scenario !== "wrong", sha },
        { status: scenario === "denied" ? 403 : 200 },
      );
    };
    function auditEvidence() {
      const { source, target: scope } = data;
      const tree = { sha: data.sourceTree };
      const attempt = {
        source,
        scope,
        agreement: io.provider.agreement,
        tip: evidence.tip,
        binding: evidence.binding,
      };
      const suite = {
        id: 70,
        ref: "refs/heads/main",
        repository_id: scope.repoId,
        actor_id: ids.bot,
        before_sha: scope.baseSha,
        after_sha: sha,
        result: "bypass",
        rule_evaluations: [plan.main, plan.authority].flatMap((group) =>
          group.rules.map((rule) => ({
            rule_type: rule.type,
            rule_source: { type: "ruleset", id: group.id, name: group.name },
            enforcement: "active",
            result: group === plan.main ? "pass" : "fail",
          })),
        ),
      };
      const recovery = {
        attempt,
        record: row,
        branch: sha,
        rules: { ...plan, suite },
        pr: {
          number: scope.prNumber,
          base: { ref: "main", repo: { id: scope.repoId } },
          head: { repo: { id: scope.sourceRepoId }, sha: scope.headSha },
          state: "closed",
          merged: true,
          merged_by: { id: ids.bot, type: "Bot" },
          merge_commit_sha: sha,
        },
        head: { sha: scope.headSha, commit: { tree } },
        commit: {
          sha,
          parents: [{ sha: scope.baseSha }, { sha: scope.headSha }],
          commit: { tree, verification: { verified: true } },
        },
      };
      return recovery;
    }
    if (scenario !== "missingAudit")
      io.audit = async (pr, result) => {
        assert.equal(pr, data.target.prNumber);
        assert.equal(result, sha);
        assert.equal(puts, 1);
        const e = auditEvidence();
        if (scenario === "lag") throw Error("not yet visible");
        if (scenario === "wrongTree") e.head.commit.tree.sha = "9".repeat(40);
        if (scenario === "wrongActor") e.pr.merged_by.id++;
        if (scenario === "failedRule")
          e.rules.suite.rule_evaluations[0].result = "fail";
        if (scenario === "lateWithdrawal") row.status = "suspended";
        return { ...e, suite: e.rules.suite };
      };
    const attempt = () => mergeWithApp(io, env, 5, send, run);
    if (scenario === "success") assert.equal(await attempt(), sha);
    else await assert.rejects(attempt());
    assert.equal(
      puts,
      [
        "success",
        "lost",
        "wrong",
        "denied",
        "revoke",
        "wrongTree",
        "wrongActor",
        "lag",
        "lateWithdrawal",
        "failedRule",
      ].includes(scenario)
        ? 1
        : 0,
      scenario,
    );
    assert.equal(
      writes,
      [
        "scope",
        "suspended",
        "bypass",
        "grant",
        "otherDecision",
        "missingAudit",
      ].includes(scenario)
        ? 0
        : 1,
      scenario,
    );
    if (scenario === "lost") {
      const { reconcileMerge } = await import("./cla-merge-audit.mjs");
      const recovery = auditEvidence();
      assert.equal(reconcileMerge(ids, recovery), "merged");
      for (const mutate of [
        (d) => delete d.attempt.source,
        (d) => d.attempt.source.prNumber++,
        (d) => d.attempt.source.sourceRepoId++,
        (d) => (d.attempt.source.headSha = "7".repeat(40)),
        (d) => (d.attempt.scope.headSha = "8".repeat(40)),
        (d) => d.rules.suite.actor_id++,
      ]) {
        const copy = structuredClone(recovery);
        mutate(copy);
        assert.equal(reconcileMerge(ids, copy), "hold");
      }
      row.status = "suspended";
      assert.equal(reconcileMerge(ids, recovery), "merged-review-required");
    }
    const before = puts;
    await assert.rejects(attempt());
    assert.equal(puts, before);
    assert.equal(revoked, scenario === "scope" ? 2 : 4, scenario);
  }
});
test("withdrawal during the final control read prevents consuming the authorization", async () => {
  const { io } = ordering();
  const control = io.control;
  let count = 0;
  io.control = async () => {
    if (++count === 2)
      io.provider.readComment = async () => {
        throw Error("withdrawn");
      };
    return control();
  };
  await assert.rejects(rehearseIntegration(io));
  assert.equal(count, 2);
  assert.equal((await io.store.read()).status, "open");
});

test("live provenance requires complete signed commits, unchanged PRs and current source review", async () => {
  const { liveSource } = await import("./cla-live-source.mjs");
  const { source, target, request, wrapper, sourceTree } = example();
  const start = Date.parse("2026-12-20T08:00:00Z");
  const account = (id) => ({ databaseId: id });
  const person = { user: account(41) };
  const signed = (c) => ({
    oid: c.sha,
    message: c.message,
    tree: { oid: sourceTree },
    author: { user: account(152498) },
    committer: { user: account(152498) },
    signature: {
      __typename: "GpgSignature",
      state: "VALID",
      isValid: true,
      keyId: "89EE65BA06C2D577",
      signer: account(152498),
    },
    parents: {
      totalCount: c.parents.length,
      nodes: c.parents.map((oid) => ({ oid })),
    },
  });
  const connection = (nodes) => ({
    nodes,
    totalCount: nodes.length,
    pageInfo: { hasNextPage: false },
  });
  const commits = connection([
    {
      commit: {
        oid: source.headSha,
        author: person,
        message: "change",
        authors: connection([person]),
        signature: { isValid: true, state: "VALID", signer: account(41) },
      },
    },
  ]);
  const original = {
    number: 1,
    createdAt: new Date(start - 5000).toISOString(),
    state: "OPEN",
    isDraft: false,
    baseRefName: "main",
    author: { __typename: "User", databaseId: 41 },
    baseRefOid: source.baseSha,
    headRefOid: source.headSha,
    headRepository: account(10),
    commits,
  };
  const pull = (r) => ({
    number: r.prNumber,
    state: "open",
    draft: false,
    merged: false,
    user: { type: "User", id: r === source ? 41 : 152498 },
    base: { ref: "main", repo: { id: r.repoId }, sha: r.baseSha },
    head: {
      ref: r === source ? "external" : "cla-integration/1",
      repo: { id: r.sourceRepoId },
      sha: r.headSha,
    },
  });
  const review = {
    user: { id: 152498, type: "User" },
    id: 15,
    state: "APPROVED",
    commit_id: source.headSha,
    submitted_at: new Date(start - 1000).toISOString(),
  };
  const pages = {
    "pulls/1": pull(source),
    "pulls/2": pull(target),
    "branches/main": { protected: true, commit: { sha: source.baseSha } },
    ["commits/" + source.headSha]: {
      sha: source.headSha,
      commit: { tree: { sha: sourceTree } },
    },
    ["compare/" + source.baseSha + "..." + source.headSha + "?per_page=1"]: {
      status: "ahead",
      merge_base_commit: { sha: source.baseSha },
    },
    "pulls/1/reviews?per_page=100": [review],
  };
  const fixture = {
    pages,
    original,
    request: signed(request),
    wrapper: signed(wrapper),
    moves: 0,
  };
  function checkSource(f, connector) {
    return liveSource(
      async (path, method, body) => {
        if (path.startsWith("/repos/dadasco/kubecmdr/issues/2/comments?"))
          return connector.api(path.slice("/repos/dadasco/kubecmdr/".length));
        if (body?.variables?.ids) {
          const { pr, comments } = await connector.api.nativeInfo();
          return {
            data: {
              repository: { databaseId: source.repoId, pullRequest: pr },
              nodes: comments,
            },
          };
        }
        if (path !== "/graphql")
          return f.pages[path.slice("/repos/dadasco/kubecmdr/".length)];
        const { head } = body.variables;
        return {
          data: {
            repository: {
              databaseId: source.repoId,
              pullRequest: head
                ? {
                    timelineItems: {
                      totalCount: 4,
                      nodes: Array(f.moves).fill({
                        __typename: "BaseRefChangedEvent",
                      }),
                      pageInfo: { hasNextPage: false },
                    },
                  }
                : f.original,
              object: head === request.sha ? f.request : f.wrapper,
            },
          },
        };
      },
      source,
      target,
      () => start,
    )();
  }
  const data = await checkSource(fixture);
  const { connectorFixture } = await import("../scripts/native-fixture.mjs");
  const { integrationReview } = await import("./evidence.mjs");
  function owned() {
    const f = structuredClone(fixture);
    const alias = 279047136;
    f.pages["pulls/1"].user.id = f.original.author.databaseId = alias;
    f.pages["pulls/1"].head.repo.owner = { id: alias, type: "User" };
    const c = f.original.commits.nodes[0].commit;
    c.committer = c.author = { user: account(alias) };
    c.authors = connection([c.author]);
    c.signature.signer = account(alias);
    f.pages["pulls/1/reviews?per_page=100"] = [];
    const bot = connectorFixture(target.prNumber);
    for (const row of bot.rows)
      row.issue_url = row.issue_url.replace("/issues/17", "/issues/2");
    bot.meta.headRefOid =
      bot.meta.history.nodes[0].commit.oid =
      bot.verdict.commit_sha =
        target.headSha;
    bot.meta.baseRefOid = target.baseSha;
    bot.receipt.body = bot.receipt.body.replace(
      "aaaaaaaaaa",
      target.headSha.slice(0, 10),
    );
    bot.render();
    return { f, bot };
  }
  const { f, bot } = owned();
  const result = await checkSource(f, bot);
  const proof = integrationReview(
    result,
    { ...target, authorId: 152498, name: "cla-integration/1" },
    start,
  );
  assert.match(proof.reviewBinding, /^codex:[a-f0-9]{64}$/);
  assert.deepEqual(proof.contributors, [279047136]);
  const objection = { ...review, state: "CHANGES_REQUESTED" };
  const approval = { ...review, id: 16 };
  const other = { ...approval, user: { id: 42, type: "User" } };
  for (const [history, allowed] of [
    [[objection, approval], true],
    [[{ ...objection, state: "DISMISSED" }], true],
    [[objection, { ...approval, state: "COMMENTED" }], false],
    [[objection, other], false],
    [[objection, approval, { ...objection, id: 17 }], false],
    [
      [
        objection,
        { ...other, state: "CHANGES_REQUESTED" },
        { ...approval, id: 17 },
      ],
      false,
    ],
  ]) {
    const sample = owned();
    sample.f.pages["pulls/1/reviews?per_page=100"] = history;
    const verified = checkSource(sample.f, sample.bot);
    if (allowed) await verified;
    else await assert.rejects(verified);
  }
  for (const change of [
    (f) => f.pages["pulls/1"].head.repo.owner.id++,
    (f) => f.pages["pulls/1"].user.id++,
    (f) =>
      (f.original.commits.nodes[0].commit.committer = { user: account(41) }),
    (f) => {
      const c = f.original.commits.nodes[0].commit;
      c.authors = connection([c.author, person]);
      c.message += "\nCo-authored-by: Other";
      f.pages["pulls/1/reviews?per_page=100"] = [review];
    },
    (f) =>
      f.pages["pulls/1/reviews?per_page=100"].push({
        ...review,
        state: "CHANGES_REQUESTED",
      }),
    (f) => (f.request.tree.oid = "9".repeat(40)),
    (f, b) => b.rows.pop(),
    (f, b) => (b.meta.baseRefOid = "8".repeat(40)),
    (f, b) => {
      b.verdict.commit_sha = source.headSha;
      b.render();
    },
    (f, b) => {
      b.verdict.has_any_findings = true;
      b.render();
    },
    (f, b) => b.receipt.user.id++,
  ]) {
    const sample = owned();
    change(sample.f, sample.bot);
    await assert.rejects(checkSource(sample.f, sample.bot));
  }
  const thirdParty = structuredClone(fixture);
  thirdParty.pages["pulls/1/reviews?per_page=100"] = [];
  await assert.rejects(checkSource(thirdParty, bot));
  const substituted = structuredClone(result);
  substituted.approval = data.approval;
  assert.throws(() => integrationProvenance(substituted, start));
  assert.throws(() =>
    integrationProvenance({ ...data, approval: result.approval }, start),
  );
  assert.equal(data.approval.reviewId, 15);
  assert.deepEqual([...data.contributors], [41]);
  for (const change of [
    (f) => f.moves++,
    (f) => (f.original.commits.pageInfo.hasNextPage = true),
    (f) => (f.original.createdAt = "2026-12-18T12:00:00Z"),
    (f) => (f.wrapper.signature.keyId = "BAD"),
    (f) => (f.pages["pulls/1"].draft = true),
    (f) => (f.pages["pulls/2"].head.ref = "other"),
    (f) => (f.pages["branches/main"].protected = false),
    (f) =>
      f.pages["pulls/1/reviews?per_page=100"].push({
        ...review,
        state: "DISMISSED",
      }),
    (f) => (f.pages["pulls/1/reviews?per_page=100"] = Array(100).fill(review)),
    (f) =>
      (f.pages["pulls/1/reviews?per_page=100"][0].commit_id = target.headSha),
  ]) {
    const f = structuredClone(fixture);
    change(f);
    await assert.rejects(checkSource(f));
  }
});

test("bind reader challenges to the protected run, guest, native review and joint decision", async () => {
  const { signControl, verifyControl } = await import("./cla-coordinator.mjs");
  const { integrationDecision } = await import("./cla-order.mjs");
  const { approved } = await import("./cla-activation.mjs");
  const { data, evidence } = ordering();
  data.approval.reviewId = 101;
  evidence.native = { digest: "9".repeat(64) };
  const decision = integrationDecision({
    source: data.source,
    scope: data.target,
    agreement: approved.revision,
    ...evidence,
  });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const input = [
    "123",
    decision,
    data,
    evidence,
    externalApproved.now,
    "a".repeat(64),
  ];
  const sole = structuredClone(input);
  const owned = sole[2],
    alias = 279047136;
  owned.sourceAuthor = owned.forkOwner = alias;
  owned.contributors = new Set([alias]);
  owned.committers = new Set([alias]);
  owned.approval = {
    ...owned.source,
    state: "CODEX_VERIFIED",
    native: { ...owned.target, digest: sole[3].native.digest },
    dismissed: false,
    expiresAt: owned.approval.expiresAt,
  };
  const ownedSignature = signControl(privateKey, ...sole);
  verifyControl(publicKey, ownedSignature, ...sole);
  for (const mutate of [
    (d) => (d.approval.native.digest = "7".repeat(64)),
    (d) => (d.approval.native.headSha = d.source.headSha),
    (d) => d.contributors.add(42),
    (d) => (d.approval.reviewerId = 152498),
    (d) => d.forkOwner++,
  ]) {
    const changed = structuredClone(sole);
    mutate(changed[2]);
    assert.throws(() => verifyControl(publicKey, ownedSignature, ...changed));
  }
  const signed = signControl(privateKey, ...input);
  verifyControl(publicKey, signed, ...input);
  assert.throws(() =>
    verifyControl(generateKeyPairSync("ed25519").publicKey, signed, ...input),
  );
  for (const mutate of [
    (a) => (a[0] = "124"),
    (a) => (a[1] = "1".repeat(64)),
    (a) => a[2].approval.reviewId++,
    (a) => a[2].contributors.add(43),
    (a) => (a[2].sourceOpen = false),
    (a) => a[3].checks[1].id++,
    (a) => a[3].guest[0].jobId++,
    (a) => (a[3].native.digest = "3".repeat(64)),
    (a) => (a[3].binding = "a".repeat(64)),
    (a) => (a[3].tip = "7".repeat(40)),
    (a) => a[3].expiresAt++,
    (a) => (a[4] = a[3].expiresAt),
    (a) => (a[5] = "b".repeat(64)),
  ]) {
    const copy = structuredClone(input);
    mutate(copy);
    assert.throws(() => verifyControl(publicKey, signed, ...copy));
  }
});

test("verify the exact six App and hosted rows, even when every conclusion says success", async () => {
  const { checkedRows } = await import("./cla-coordinator.mjs");
  const { data, evidence } = ordering();
  const rev = data.target;
  const rows = evidence.checks.map((c) => ({
    id: c.id,
    app: { id: c.issuer },
    head_sha: rev.headSha,
    status: "completed",
    conclusion: "success",
    external_id: JSON.stringify(rev),
    name: c.name,
  }));
  const list = { total_count: 6, check_runs: rows };
  const parity = { jobs: [5, 6] };
  assert.deepEqual(checkedRows(rev, list, parity), evidence.checks);
  for (const change of [
    (l) => l.total_count++,
    (l) => l.check_runs.pop(),
    (l) => l.check_runs[0].app.id++,
    (l) => (l.check_runs[0].external_id = JSON.stringify(data.source)),
    (l) => (l.check_runs[3].status = "queued"),
    (l) => (l.check_runs[0].conclusion = "skipped"),
    (l) => (l.check_runs[0].id = 2),
    (l) => (l.check_runs[1].head_sha = rev.baseSha),
    (l) => (l.check_runs[4].id = 99),
  ]) {
    const copy = structuredClone(list);
    change(copy);
    assert.throws(() => checkedRows(rev, copy, parity));
  }
});
test("reject ambiguous, missing or mismatched GitHub audit suites", async () => {
  const { readAudit } = await import("./cla-coordinator.mjs");
  const { target } = example(),
    sha = "7".repeat(40);
  const row = {
    before_sha: target.baseSha,
    after_sha: sha,
    id: 12,
    result: "bypass",
  };
  let rows = [row];
  const api = async (path) =>
    path.includes("?") ? rows : path.startsWith("rulesets/") ? row : { sha };
  assert.equal((await readAudit(api, target, sha)).suite.id, 12);
  for (rows of [
    [],
    [row, row],
    [{ ...row, result: "fail" }],
    [{ ...row, after_sha: target.headSha }],
    [{ ...row, id: 13 }],
  ])
    await assert.rejects(readAudit(api, target, sha));
});

test("integration review preserves the exact signed fork history and no other incoming commits", async () => {
  const { integrationReview, verifyIntegrationHistory } =
    await import("./evidence.mjs");
  const data = example();
  data.approval.reviewId = 3;
  data.sourceCommits = [data.source.headSha];
  const pr = {
    ...data.target,
    authorId: data.targetAuthor,
    name: data.targetBranch,
  };
  const verified = integrationReview(data, pr, 200);
  const commits = [data.source.headSha, data.wrapper.sha, data.request.sha].map(
    (sha) => ({
      sha,
      commit: {
        verification: { verified: true },
        tree: { sha: data.sourceTree },
      },
    }),
  );
  verifyIntegrationHistory(commits, verified);
  assert.deepEqual(verified.contributors, [41, 42]);
  for (const change of [
    (c) => c.pop(),
    (c) => c.push(c[1]),
    (c) => (c[0].sha = "9".repeat(40)),
    (c) => (c[1].commit.tree.sha = data.main),
    (c) => (c[0].commit.verification.verified = false),
  ]) {
    const copy = structuredClone(commits);
    change(copy);
    assert.throws(() => verifyIntegrationHistory(copy, verified));
  }
  assert.throws(() =>
    integrationReview(data, { ...pr, name: "fix/elsewhere" }, 200),
  );
  assert.throws(() =>
    integrationReview(data, { ...pr, headSha: data.source.headSha }, 200),
  );
});

test("a withdrawal at either relay round cannot be overwritten by a delayed signature", async () => {
  const { relay } = await import("./cla-relay.mjs");
  const { slot } = await import("./cla-order.mjs");
  for (const phase of [1, 2]) {
    const { io, evidence } = ordering();
    const link = relay(
      io.store,
      { ...evidence, run: "5", commitment: "1".repeat(64) },
      io.provider.now,
    );
    let row = await link.read();
    const step = (i) =>
      link.ask(row, i, String(i).repeat(64), (pending) =>
        link.answer(pending, async () => {
          if (phase === i) await suspendAuthorizations(io.store);
          return Buffer.alloc(64);
        }),
      );
    if (phase === 2) row = await step(1);
    await assert.rejects(step(phase));
    const result = slot(await io.store.read());
    assert.deepEqual(result, {
      binding: evidence.binding,
      decision: null,
      status: "suspended",
    });
  }
});

test("relay rejects cross-run, repeated, malformed and expired requests without a fresh write", async () => {
  const { relay } = await import("./cla-relay.mjs");
  const { slot } = await import("./cla-order.mjs");
  const { io, evidence } = ordering();
  const opts = { ...evidence, run: "5", commitment: "1".repeat(64) };
  const link = relay(io.store, opts, io.provider.now);
  const open = await link.read();
  const first = await link.ask(open, 1, "3".repeat(64), (pending) =>
    link.answer(pending, () => Buffer.alloc(64)),
  );
  await assert.rejects(link.ask(first, 1, "4".repeat(64)));
  await assert.rejects(link.ask(first, 2, "3".repeat(64)));
  await assert.rejects(link.answer(first, () => Buffer.alloc(64)));
  await assert.rejects(
    relay(io.store, { ...opts, run: "6" }, io.provider.now).read(),
  );
  await assert.rejects(relay(io.store, opts, () => opts.expiresAt).read());
  assert.throws(() => slot({ ...first, status: "suspended" }));
  assert.throws(() =>
    slot({ ...first, relay: { ...first.relay, answer: "bad" } }),
  );
  assert.deepEqual(await io.store.read(), first);
});

test("require all three protected approvals on the exact first run", async () => {
  const { inspectExternalDeployment } = await import("./cla-coordinator.mjs");
  const { source, target, main } = example();
  const path = ".github/workflows/cla-coordinate.yml";
  const env = {
    GITHUB_RUN_ID: "1",
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_ACTOR_ID: "152498",
    GITHUB_JOB: "merge",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_SHA: main,
    GITHUB_WORKFLOW_SHA: main,
    GITHUB_REPOSITORY_ID: "1493706001",
    GITHUB_WORKFLOW_REF: "dadasco/kubecmdr/" + path + "@refs/heads/main",
    CLA_EXTERNAL_ENABLED: "true",
    CLA_COLLECTION_ENABLED: "true",
  };
  const repo = { id: target.repoId },
    actor = { id: 152498 };
  const run = {
    id: 1,
    actor,
    triggering_actor: actor,
    repository: repo,
    head_repository: repo,
    head_branch: "main",
    head_sha: main,
    run_attempt: 1,
    event: "workflow_dispatch",
    path,
    status: "in_progress",
    display_title:
      "External PR #1 at " + source.headSha + " via #2 at " + target.headSha,
  };
  const approval = {
    state: "approved",
    user: actor,
    environments: [
      { name: "cla-intake", id: 31202628643 },
      { name: "cla-reader", id: 31202630341 },
      { name: "cla-merge", id: 31386322351 },
    ],
  };
  const validate = ({ run, approval, env }) =>
    inspectExternalDeployment(
      async (key) =>
        ({
          "actions/runs/1": run,
          "actions/runs/1/approvals": [approval],
          "branches/main": { protected: true, commit: { sha: main } },
        })[key],
      env,
      source,
      target,
    );
  await validate({ run, approval, env });
  const { checkExternalRun } = await import("./cla-coordinator.mjs");
  const branch = { protected: true, commit: { sha: main } };
  const waiting = { ...run, status: "waiting" };
  checkExternalRun(waiting, branch, "1", source, target, "waiting");
  assert.throws(() =>
    checkExternalRun(run, branch, "1", source, target, "waiting"),
  );
  assert.throws(() =>
    checkExternalRun(waiting, branch, "2", source, target, "waiting"),
  );
  await assert.rejects(validate({ run: waiting, approval, env }));
  for (const change of [
    (f) => f.run.run_attempt++,
    (f) => (f.run.head_sha = source.headSha),
    (f) => (f.env.CLA_EXTERNAL_ENABLED = "false"),
    (f) => (f.run.display_title += "!"),
    (f) => f.approval.environments.pop(),
    (f) => f.approval.environments[1].id++,
    (f) => (f.approval.user = { id: 9 }),
    (f) => (f.approval.state = "rejected"),
  ]) {
    const copy = structuredClone({ run, approval, env });
    change(copy);
    await assert.rejects(validate(copy));
  }
});

test("only fresh double coverage can sign a run-bound reader response", async () => {
  const { readerResponse, verifyControl } =
    await import("./cla-coordinator.mjs");
  const { approved } = await import("./cla-activation.mjs");
  const { integrationDecision } = await import("./cla-order.mjs");
  const { io, data } = rehearsal();
  const { evidence: control } = ordering();
  control.native = { digest: "a".repeat(64) };
  data.approval.reviewId = 3;
  const clock = io.provider.now();
  io.provider.agreement = approved.revision;
  let calls = 0;
  io.change = (rows) => {
    calls++;
    for (const row of rows) row.revision = approved.revision;
  };
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const challenge = { run: "55", control, challenge: "1".repeat(64) };
  const window = { ...control, deadline: clock + 15000 };
  const decision = integrationDecision({
    ...control,
    source: data.source,
    scope: data.target,
    agreement: approved.revision,
  });
  const signature = await readerResponse(io, privateKey, challenge, window);
  assert.equal(calls, 2);
  verifyControl(
    publicKey,
    signature,
    challenge.run,
    decision,
    data,
    control,
    clock,
    challenge.challenge,
  );
  await assert.rejects(
    readerResponse(io, privateKey, challenge, {
      ...window,
      deadline: clock + 1,
    }),
  );
  await assert.rejects(
    readerResponse(io, privateKey, challenge, {
      ...window,
      binding: "2".repeat(64),
    }),
  );
  io.change = (rows) => {
    for (const r of rows) r.revision = approved.revision;
    rows[0].revoked = true;
  };
  await assert.rejects(readerResponse(io, privateKey, challenge, window));
});

test("reply worker discovers two fresh challenges, never signs a replay or retries a lost reply", async () => {
  const { replyWorker, relay } = await import("./cla-relay.mjs");
  const { io, evidence } = ordering();
  const opts = { ...evidence, run: "5", commitment: "1".repeat(64) };
  const sender = relay(io.store, opts, io.provider.now);
  let count = 0;
  const sign = async (pending) => {
    assert.equal(pending.relay.round, ++count);
    assert.equal(pending.relay.answer, null);
    return Buffer.alloc(64, count);
  };
  const respond = replyWorker(io.store, opts, sign, io.provider.now);
  const one = await sender.ask(await sender.read(), 1, "a".repeat(64), () =>
    respond(),
  );
  await assert.rejects(replyWorker(io.store, opts, sign, io.provider.now)());
  const two = await sender.ask(one, 2, "b".repeat(64), () => respond());
  assert.equal(two.relay.answer, Buffer.alloc(64, 2).toString("base64url"));
  await assert.rejects(respond());
  assert.equal(count, 2);
});
test("reply worker stops after withdrawal, cross-run evidence, a lost write or expiry", async () => {
  const { replyWorker } = await import("./cla-relay.mjs");
  for (const fault of ["withdraw", "run", "lost", "expiry", "skip", "busy"]) {
    const opts = {
      binding: "1".repeat(64),
      run: "3",
      expiresAt: 50000,
      commitment: "a".repeat(64),
    };
    const { binding, ...fields } = opts;
    let row = {
      binding,
      status: "open",
      decision: null,
      relay: { ...fields, round: 1, challenge: "b".repeat(64), answer: null },
    };
    if (fault === "run") row.relay.run = "4";
    if (fault === "skip") row.relay.round = 2;
    let time = 1,
      writes = 0,
      signs = 0;
    const store = {
      read: async () => structuredClone(row),
      replace: async (old, next) => {
        writes++;
        if (!isDeepStrictEqual(row, old)) return false;
        row = next;
        if (fault === "lost") throw Error("uncertain");
        return true;
      },
    };
    const respond = replyWorker(
      store,
      opts,
      async () => {
        signs++;
        if (fault === "expiry") time = 50000;
        if (fault === "withdraw")
          row = { binding, status: "suspended", decision: null };
        return Buffer.alloc(64);
      },
      () => time,
    );
    const attempt = respond();
    if (fault === "busy") {
      await assert.rejects(respond());
      await attempt;
    } else await assert.rejects(attempt);
    if (fault !== "busy") await assert.rejects(respond());
    assert.equal(signs, ["run", "skip"].includes(fault) ? 0 : 1);
    assert.equal(writes, ["lost", "withdraw", "busy"].includes(fault) ? 1 : 0);
    if (fault === "withdraw") assert.equal(row.status, "suspended");
  }
});

test("the reply transport only answers observed challenges with a scoped session", async () => {
  const { serveReplies } = await import("./cla-coordinator.mjs");
  const { issueOrderSession } = await import("./cla-order-session.mjs");
  const { withStorage } = await import("./cla-storage.mjs");
  const { readFile, writeFile } = await import("node:fs/promises");
  const R2_ACCOUNT_ID = "a".repeat(32);
  const credentials = {
    R2_ACCOUNT_ID,
    R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64),
  };
  const session = {
    R2_ACCOUNT_ID,
    CLA_ORDER_SESSION: issueOrderSession(credentials),
  };
  const binding = "1".repeat(64);
  const fields = {
    run: "5",
    expiresAt: Date.now() + 60000,
    commitment: "2".repeat(64),
  };
  const opts = { binding, ...fields };
  const pending = (round) => ({
    binding,
    status: "open",
    decision: null,
    relay: {
      ...fields,
      round,
      challenge: String(round).repeat(64),
      answer: null,
    },
  });
  let row = pending(1),
    writes = 0;
  const run = async (cmd, args, { env }) => {
    assert.equal(args[args.indexOf("--key") + 1], "v1/order/current");
    const tag = '"' + String(writes + 1).repeat(32) + '"';
    if (args[1] === "get-object") {
      await writeFile(args.at(-1), JSON.stringify(row));
      return { stdout: JSON.stringify({ ETag: tag }) };
    }
    assert.equal(args[1], "put-object");
    assert.ok(env.AWS_SESSION_TOKEN);
    assert.equal(args[args.indexOf("--if-match") + 1], tag);
    const next = JSON.parse(await readFile(args.at(-1), "utf8"));
    assert.deepEqual(next, {
      ...row,
      relay: {
        ...row.relay,
        answer: Buffer.alloc(64, row.relay.round).toString("base64url"),
      },
    });
    writes++;
    row = writes === 1 ? pending(2) : next;
    return {
      stdout: JSON.stringify({
        ETag: '"' + String(writes + 1).repeat(32) + '"',
      }),
    };
  };
  const request = async function (observed) {
    assert.equal(arguments.length, 1);
    assert.deepEqual(observed, pending(writes + 1));
    await withStorage(
      "reader",
      credentials,
      async (_, __, check) => {
        assert.equal(await check(binding, observed), true);
        await assert.rejects(check(binding, pending(writes === 0 ? 2 : 1)));
      },
      run,
    );
    const bytes = Buffer.alloc(64, observed.relay.round);
    observed.relay.run = "6";
    return bytes;
  };
  await assert.rejects(
    serveReplies({ ...session, ...credentials }, opts, request, run),
  );
  await withStorage(
    "reply",
    session,
    async (store) => {
      const old = await store.read();
      await assert.rejects(
        store.replace(old, {
          binding,
          status: "consumed",
          decision: "d".repeat(64),
        }),
      );
      await assert.rejects(store.replace(old, pending(2)));
    },
    run,
  );
  await withStorage(
    "merge",
    session,
    async (store) => {
      const old = await store.read();
      await assert.rejects(
        store.replace(old, {
          ...old,
          relay: {
            ...old.relay,
            answer: Buffer.alloc(64).toString("base64url"),
          },
        }),
      );
    },
    run,
  );
  assert.equal(writes, 0);
  const { readerEndpoint } = await import("./cla-private-link.mjs");
  const receive = readerEndpoint(
    opts,
    () => withStorage("challenge", credentials, (read) => read(), run),
    request,
  );
  await serveReplies(session, opts, receive, run);
  assert.equal(writes, 2);
});

test("an independently polling reply worker can start before either challenge", async () => {
  const { replyWorker, relay } = await import("./cla-relay.mjs");
  const { io, evidence } = ordering();
  const opts = { ...evidence, run: "5", commitment: "1".repeat(64) };
  const sender = relay(io.store, opts, io.provider.now);
  const respond = replyWorker(
    io.store,
    opts,
    async (pending) => Buffer.alloc(64, pending.relay.round),
    io.provider.now,
  );
  const answering = (async () => {
    await respond();
    await respond();
  })();
  const one = await sender.ask(await sender.read(), 1, "a".repeat(64));
  const two = await sender.ask(one, 2, "b".repeat(64));
  await answering;
  assert.equal(two.relay.answer, Buffer.alloc(64, 2).toString("base64url"));
});

test("external evidence binds the run, both revisions, source review, guest job and live rules", async () => {
  const { externalStatement, verifyExternalRules } =
    await import("./cla-external-proof.mjs");
  const { authorityPreview } = await import("./cla-merge-audit.mjs");
  const { data, evidence, io } = ordering();
  const now = io.provider.now();
  data.approval.reviewId = 121;
  const plan = authorityPreview({
    main: 29527607,
    authority: 30037113,
    policy: 6214250,
    release: 6214253,
    merger: 6296080,
    bot: 371003947,
  });
  const rows = [];
  const rules = {};
  for (const [name, id] of [
    ["main", 29527607],
    ["authority", 30037113],
  ]) {
    rules["rulesets/" + id] = {
      ...plan[name],
      id,
      source_type: "Repository",
      source: "dadasco/kubecmdr",
      updated_at: new Date(now - 1000).toISOString(),
    };
    rows.push(
      ...plan[name].rules.map(({ type }) => ({
        type,
        ruleset_id: id,
        ruleset_source_type: "Repository",
      })),
    );
  }
  rules["rules/branches/main?per_page=100"] = rows;
  const api = async (p) => structuredClone(rules[p]);
  const context = { run: "45", data, guest: evidence.guest, issued: now };
  const expected = await externalStatement(api, context, () => now);
  const verify = async (message) => message === expected;
  const main = rules["rulesets/29527607"],
    update = rules["rulesets/30037113"];
  delete main.bypass_actors;
  delete update.bypass_actors;
  await assert.rejects(externalStatement(api, context, () => now));
  const check = (ctx = context, t = now, fn = verify) =>
    verifyExternalRules(api, ctx, fn, () => t);
  assert.deepEqual(
    (await check()).authority.bypass_actors,
    plan.authority.bypass_actors,
  );
  for (const change of [
    (c) => (c.run = "46"),
    (c) => (c.run = "045"),
    (c) => c.issued--,
    (c) => c.data.approval.reviewId++,
    (c) => (c.data.source.headSha = "f".repeat(40)),
    (c) => c.data.target.prNumber++,
    (c) => c.guest.forEach((x) => x.runId++),
    (c) => c.guest[0].jobId++,
    (c) => (c.guest[0].external = false),
    (c) => (c.guest[0].controller = "f".repeat(64)),
    (c) => c.guest.pop(),
    (c) => (c.guest[0].verified = false),
  ]) {
    const bad = structuredClone(context);
    change(bad);
    await assert.rejects(check(bad));
  }
  await assert.rejects(check(context, now - 1));
  await assert.rejects(check(context, now + 900000));
  await assert.rejects(check(context, now, async () => false));
  await assert.rejects(
    check(context, now, async () => {
      update.updated_at = new Date(now - 1).toISOString();
      return true;
    }),
  );
  update.updated_at = main.updated_at;
  update.bypass_actors = [];
  await assert.rejects(check());
  delete update.bypass_actors;
  main.bypass_actors = [{ actor_type: "OrganizationAdmin" }];
  await assert.rejects(check());
  delete main.bypass_actors;
  rows.pop();
  await assert.rejects(check());
});
