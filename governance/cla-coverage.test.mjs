import { suspendAuthorizations } from "./cla-order.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readCoverage } from "./cla-coverage.mjs";
import { externalApproved, commentFixture } from "./fixtures.mjs";
import {
  recheckExternal,
  rehearseMerge,
  rehearseAuthorization,
} from "./cla-recheck.mjs";
import { decide } from "./decision.mjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
function service(change = () => {}) {
  return {
    publicKey,
    effectiveAt: externalApproved.now - 2000,
    readComment: commentFixture,
    agreement: externalApproved.cla.revision,
    now: () => externalApproved.now,
    async request({ domain, nonce }) {
      const receipt = structuredClone(externalApproved.cla.receipts[0]);
      delete receipt.verified;
      const response = {
        domain,
        nonce,
        issuedAt: externalApproved.now,
        receipts: [receipt],
      };
      change(receipt, response);
      for (const row of response.receipts) {
        row.commentId ??= 100 + row.id;
        row.acceptancePR ??= 8;
      }
      const payload = JSON.stringify(response);
      return {
        payload,
        signature: sign(null, Buffer.from(payload), privateKey),
      };
    },
  };
}

function company(r) {
  r.organizationId = 51;
  r.grant = { ...r, representativeId: 52, authorityVerified: true };
}

test("authenticated individual and company records still require independent coverage and review", async () => {
  const s = structuredClone(externalApproved);
  s.externalCoauthors.push(43);
  s.identities[2].organizationId = 51;
  const provider = service((r, response) => {
    const second = { ...r, id: 43 };
    company(second);
    response.receipts.push(second);
  });
  s.cla.receipts = await readCoverage(s, provider);
  assert.deepEqual(decide(s), []);
  s.identities[2].organizationId = 99;
  assert.ok(decide(s).length);
  s.identities[2].organizationId = 51;
  s.reviews = [];
  assert.ok(decide(s).length);
});

const blocked = (provider) =>
  assert.rejects(readCoverage(externalApproved, provider), {
    message: "CLA coverage unavailable",
  });
test("reject replay, wrong signer, altered bytes and provider outage without leaking errors", async () => {
  const provider = service();
  const first = provider.request;
  let previous;
  provider.request = async (challenge) => (previous ??= await first(challenge));
  await readCoverage(externalApproved, provider);
  await blocked(provider);
  await blocked({
    ...service(),
    publicKey: generateKeyPairSync("ed25519").publicKey,
  });
  await blocked({
    ...service(),
    request: async (challenge) => {
      const packet = await first(challenge);
      packet.payload += " ";
      return packet;
    },
  });
  await blocked({
    ...service(),
    request: async () => {
      throw Error("private provider details");
    },
  });
});

for (const [name, change] of Object.entries({
  domain: (_, packet) => (packet.domain = "other"),
  nonce: (_, packet) => (packet.nonce = "stale"),
  duplicate: (r, packet) => packet.receipts.push(r),
  empty: (_, packet) => (packet.receipts = []),
  future: (_, packet) => packet.issuedAt++,
  untrustedFlag: (r) => (r.verified = true),
  swappedComment: (r) => (r.commentId = 143),
  wrongAcceptancePR: (r) => (r.acceptancePR = 9),
  oldAgreement: (r) => (r.revision = "f".repeat(64)),
  wrongFork: (r) => r.sourceRepoId++,
  wrongPR: (r) => r.prNumber++,
  wrongBase: (r) => (r.baseSha = "c".repeat(40)),
  wrongHead: (r) => (r.headSha = "d".repeat(40)),
  unknownOwner: (r) => delete r.organizationId,
  revoked: (r) => (r.revoked = true),
  disputed: (r) => (r.disputed = true),
  longLifetime: (r) => r.expiresAt++,
  expired: (r) => (r.expiresAt = externalApproved.now),
  absentGrant: (r) => (r.organizationId = 51),
  mismatchedGrant: (r) => {
    company(r);
    r.grant.id++;
  },
  grantBeforeEffectiveDate: (r) => {
    company(r);
    r.grant.acceptedAt = externalApproved.now - 2001;
  },
  expiredGrant: (r) => {
    company(r);
    r.grant.expiresAt = externalApproved.now;
  },
  unverifiedAuthority: (r) => {
    company(r);
    r.grant.authorityVerified = false;
  },
}))
  test("reject signed CLA response with " + name, () =>
    blocked(service(change)),
  );

for (const [name, alter] of Object.entries({
  deletion: (pair) => delete pair.current,
  edited: (pair) => (pair.current.lastEditedAt = pair.current.createdAt),
  missingHistory: (pair) => delete pair.current.lastEditedAt,
  copiedText: (pair) => (pair.original.body = "unrelated"),
  wrongSender: (pair) => pair.original.senderId++,
  wrongAction: (pair) => (pair.original.action = "edited"),
  app: (pair) => (pair.current.viaApp = true),
  bot: (pair) => (pair.current.authorType = "Bot"),
  differentAccount: (pair) => pair.current.authorId++,
  differentComment: (pair) => pair.current.commentId++,
  differentTime: (pair) => pair.current.createdAt++,
  issue: (pair) => (pair.original.isPullRequest = false),
  moved: (pair) => pair.current.prNumber++,
  fork: (pair) => pair.original.repoId++,
  quoted: (pair) => (pair.current.body = "> " + pair.current.body),
  differentTerms: (pair) =>
    (pair.current.body = pair.current.body.replace(
      "e".repeat(64),
      "f".repeat(64),
    )),
}))
  test("reject GitHub evidence with " + name, () =>
    blocked({
      ...service(),
      readComment(...args) {
        const pair = commentFixture(...args);
        alter(pair);
        return pair;
      },
    }),
  );

test("reject pre-adoption comments and expiry during GitHub lookup", async () => {
  await blocked({ ...service(), effectiveAt: externalApproved.now });
  let time = externalApproved.now;
  await blocked({
    ...service(),
    now: () => time,
    readComment(...args) {
      time += 60_000;
      return commentFixture(...args);
    },
  });
});

function attempt(change, currentCommit = async () => "a".repeat(40)) {
  const state = structuredClone(externalApproved);
  const provider = service(change);
  const evidence = {
    state,
    open: true,
    draft: false,
    policy: { ...state.automated, name: "kubecmdr-policy", appId: 3 },
    invalidationPending: false,
  };
  const read = async () => evidence;
  return {
    provider,
    evidence,
    run: () =>
      recheckExternal(externalApproved, {
        provider,
        currentCommit,
        read,
        appId: 3,
        maintainerId: 10,
      }),
  };
}
test("a previous green result requires two new challenges and stable policy evidence", async () => {
  const nonces = new Set();
  const f = attempt((_, reply) => nonces.add(reply.nonce));
  f.evidence.state.cla.receipts = [];
  await f.run();
  assert.equal(nonces.size, 2);
});
for (const [label, mutate] of Object.entries({
  withdrawal: (r) => (r.revoked = true),
  dispute: (r) => (r.disputed = true),
  expiry: (r) => (r.expiresAt = externalApproved.now),
  changedCoverage: (r) => r.expiresAt--,
  wrongBase: (r) => (r.baseSha = "c".repeat(40)),
  outage: () => {
    throw Error("private diagnostic");
  },
}))
  test(
    "green check cannot mask " + label + " during the final challenge",
    async () => {
      let count = 0;
      const f = attempt((r) => {
        if (++count === 2) mutate(r);
      });
      await assert.rejects(f.run(), {
        message: "External recheck unavailable",
      });
      assert.equal(count, 2);
    },
  );
for (const [label, alter] of Object.entries({
  approval: (e) => (e.state.reviews = []),
  invalidation: (e) => (e.invalidationPending = true),
  ambiguous: (e) => delete e.invalidationPending,
  closed: (e) => (e.open = false),
  draft: (e) => (e.draft = true),
  disabled: (e) => (e.state.cla.enabled = false),
  stale: (e) => (e.state.headSha = "d".repeat(40)),
  policy: (e) => (e.policy.conclusion = "skipped"),
  issuer: (e) => e.policy.appId++,
  context: (e) => (e.policy.name = "other"),
  staleCheck: (e) => (e.policy.headSha = "d".repeat(40)),
  unverified: (e) => (e.policy.verified = false),
  maintainer: (e) => e.state.maintainerId++,

  change: (e) => (e.state.impact.documentation = "Changed"),
}))
  test("reject " + label + " on final policy read", async () => {
    let count = 0;
    const f = attempt(() => {
      if (++count === 2) alter(f.evidence);
    });
    await assert.rejects(f.run(), { message: "External recheck unavailable" });
    assert.equal(count, 2);
  });

test("a company grant expiring during the final policy read stops the rehearsal", async () => {
  const f = attempt((r) => {
    company(r);
    r.grant.expiresAt = externalApproved.now + 500;
  });
  f.evidence.state.identities.find((i) => i.id === 42).organizationId = 51;
  let reads = 0;
  const read = async () => {
    if (++reads === 2) f.provider.now = () => externalApproved.now + 500;
    return f.evidence;
  };
  await assert.rejects(
    recheckExternal(externalApproved, {
      provider: f.provider,
      currentCommit: async () => "a".repeat(40),
      read,
      appId: 3,
      maintainerId: 10,
    }),
    { message: "External recheck unavailable" },
  );
  assert.equal(reads, 2);
});

test("a missed withdrawal notification cannot reuse a green result in the recheck", async () => {
  for (const at of [1, 2, 3]) {
    let calls = 0;
    const f = attempt(undefined, async () =>
      ++calls === at ? null : "a".repeat(40),
    );
    await assert.rejects(f.run(), { message: "External recheck unavailable" });
    assert.equal(calls, at);
    assert.equal(f.evidence.policy.conclusion, "success");
  }
});

test("renewing the same private tip between challenges cannot reuse an old green check", async () => {
  const { approvalWindow, approvalValue } = await import("./cla-window.mjs");
  const expected = "a".repeat(40);
  const now = () => externalApproved.now;
  let value = approvalValue(expected, now());
  const currentCommit = approvalWindow({
    recoveryCutoff: async () => 1,
    expected,
    now,
    get: async () => ({
      name: "CLA_APPROVAL_WINDOW",
      updated_at: new Date(now()).toISOString(),
      value,
    }),
  });
  let count = 0;
  const f = attempt(() => {
    if (++count === 2) value = approvalValue(expected, now());
  }, currentCommit);
  await assert.rejects(f.run(), { message: "External recheck unavailable" });
  assert.equal(count, 2);
});

for (const fault of ["suspended", "expired", "unavailable"]) {
  test(
    "a stale green check cannot survive a final window read that is " + fault,
    async () => {
      const { approvalWindow, approvalValue } =
        await import("./cla-window.mjs");
      const expected = "a".repeat(40);
      const issued = externalApproved.now;
      let time = issued;
      const value = approvalValue(expected, issued);
      let phase = 0,
        reads = 0;
      const currentCommit = approvalWindow({
        recoveryCutoff: async () => 1,
        expected,
        now: () => time,
        get: async () => {
          reads++;
          if (phase === 2) {
            if (fault === "expired") time = issued + 60000;
            if (fault === "unavailable") throw Error("private diagnostic");
          }
          return {
            name: "CLA_APPROVAL_WINDOW",
            updated_at: new Date(issued).toISOString(),
            value: phase === 2 && fault === "suspended" ? "suspended" : value,
          };
        },
      });
      const f = attempt(() => {
        phase++;
      }, currentCommit);
      await assert.rejects(f.run(), {
        message: "External recheck unavailable",
      });
      assert.equal(phase, 2);
      assert.equal(reads, 3);
      assert.equal(f.evidence.policy.conclusion, "success");
      assert.equal(f.evidence.invalidationPending, false);
    },
  );
}

function boundary(change = () => {}) {
  const f = attempt();
  const expected = "a".repeat(40);
  const currentCommit = Object.assign(async () => expected, {
    binding: () => "e".repeat(64),
  });
  const gate = rehearseMerge(externalApproved, {
    provider: f.provider,
    currentCommit,
    read: async () => f.evidence,
    appId: 3,
    maintainerId: 10,
  });
  return {
    gate,
    f,
    currentCommit,
    finish: async () => {
      await gate.verify();
      change(gate, f);
      await gate.commit();
    },
  };
}
test("a withdrawal after the final read wins even if the public check stays green", async () => {
  const { gate, f, finish } = boundary((g) => g.withdraw());
  await assert.rejects(finish);
  assert.equal(f.evidence.policy.conclusion, "success");
  assert.equal(gate.state(), "withdrawn");
  await assert.rejects(gate.commit());
});
test("refuse an early commit and consume a successful attempt exactly once", async () => {
  const { gate, finish } = boundary();
  await assert.rejects(gate.commit());
  await finish();
  assert.equal(gate.state(), "merged");
  await assert.rejects(gate.commit());
  await assert.rejects(gate.verify());
  assert.throws(() => gate.withdraw());
});
test("withdrawal during the second challenge cannot be lost", async () => {
  const { gate, f, finish } = boundary();
  const request = f.provider.request;
  let count = 0;
  f.provider.request = async (data) => {
    if (++count === 2) gate.withdraw();
    return request(data);
  };
  await assert.rejects(finish);
  assert.equal(count, 2);
  assert.equal(gate.state(), "withdrawn");
});
test("a changed clock or expired grant cannot reuse a verified attempt", async () => {
  for (const delta of [-1, 500, 60000]) {
    const { gate, finish, f } = boundary(
      (_, f) => (f.provider.now = () => externalApproved.now + delta),
    );
    f.evidence.state.reviews[0].expiresAt = externalApproved.now + 500;
    await assert.rejects(finish);
    await assert.rejects(gate.commit());
  }
});

test("withdrawal or a changed binding during the commit cannot be overwritten", async () => {
  for (const suspend of [true, false]) {
    const { gate, currentCommit } = boundary();
    await gate.verify();
    const saved = currentCommit.binding;
    currentCommit.binding = () => {
      if (suspend) gate.withdraw();
      return suspend ? saved() : "1".repeat(64);
    };
    await assert.rejects(gate.commit());
    assert.equal(gate.state(), suspend ? "withdrawn" : "failed");
  }
});

test("commit rechecks missed changes after a green preflight", async () => {
  for (const change of [
    (f) => {
      f.evidence.invalidationPending = true;
    },
    (f) => {
      f.evidence.policy.conclusion = "failure";
    },
    (f) => {
      f.evidence.state.headSha = "9".repeat(40);
    },
    (f) => {
      f.provider.request = async () => {
        throw Error("withdrawn");
      };
    },
    (f) => {
      f.provider.readComment = async () => null;
    },
  ]) {
    const { gate, f } = boundary();
    await gate.verify();
    change(f);
    await assert.rejects(async () => gate.commit());
    assert.equal(gate.state(), "failed");
  }
});
test("withdrawal during the final challenge beats the commit and any concurrent retry", async () => {
  const { gate, f } = boundary();
  await gate.verify();
  const saved = f.provider.request;
  let challenges = 0;
  f.provider.request = async (q) => {
    if (++challenges === 2) gate.withdraw();
    return saved(q);
  };
  const pending = gate.commit();
  await assert.rejects(async () => gate.commit());
  await assert.rejects(pending);
  assert.equal(challenges, 2);
  assert.equal(gate.state(), "withdrawn");
});

function orderedAttempt() {
  const f = attempt();
  const binding = "e".repeat(64);
  const deps = {
    provider: f.provider,
    read: async () => f.evidence,
    appId: 3,
    maintainerId: 10,
    currentCommit: Object.assign(async () => "a".repeat(40), {
      binding: () => binding,
    }),
  };
  let row = { binding, status: "open", decision: null };
  const store = {
    async read() {
      return structuredClone(row);
    },
    async replace(previous, next) {
      if (JSON.stringify(previous) !== JSON.stringify(row)) return false;
      row = structuredClone(next);
      return true;
    },
  };
  return {
    store,
    deps,
    authorize: (s = store) => rehearseAuthorization(externalApproved, deps, s),
  };
}

test("a withdrawal at the conditional write wins despite a green PR and fresh challenges", async () => {
  const { store, authorize } = orderedAttempt();
  await assert.rejects(
    authorize({
      ...store,
      async replace(old, next) {
        await suspendAuthorizations(store);
        return store.replace(old, next);
      },
    }),
  );
  assert.equal((await store.read()).status, "suspended");
  assert.equal((await store.read()).decision, null);
});

test("authorization first preserves only the winning decision on a racing withdrawal", async () => {
  const { store, authorize } = orderedAttempt();
  let first = true;
  await suspendAuthorizations({
    ...store,
    async replace(old, next) {
      if (first) {
        first = false;
        await authorize();
      }
      return store.replace(old, next);
    },
  });
  const saved = await store.read();
  assert.equal(saved.status, "suspended");
  assert.match(saved.decision, /^[0-9a-f]{64}$/);
  await suspendAuthorizations(store);
  assert.deepEqual(await store.read(), saved);
  await assert.rejects(authorize());
});

test("two workers cannot consume one approval twice", async () => {
  const { authorize } = orderedAttempt();
  const results = await Promise.allSettled([authorize(), authorize()]);
  assert.equal(results.filter((x) => x.status === "fulfilled").length, 1);
});

test("lost authorization reply and expiry during storage never permit retry", async () => {
  for (const lost of [true, false]) {
    const { store, authorize, deps } = orderedAttempt();
    await assert.rejects(
      authorize({
        ...store,
        async replace(old, next) {
          await store.replace(old, next);
          if (lost) throw Error("private diagnostic");
          deps.provider.now = () => externalApproved.now + 60000;
          return true;
        },
      }),
      { message: "Final authorization unavailable" },
    );
    assert.equal((await store.read()).status, "consumed");
    await assert.rejects(authorize());
  }
});

test("missing, changed or stale approval slots cannot authorize", async () => {
  for (const change of [
    () => null,
    (x) => ({ ...x, binding: "b".repeat(64) }),
    (x) => ({ ...x, status: "suspended" }),
    (x) => ({ ...x, decision: "a".repeat(64) }),
  ]) {
    const { store, authorize } = orderedAttempt();
    await assert.rejects(
      authorize({
        ...store,
        read: async () => change(await store.read()),
        replace: async () => assert.fail(),
      }),
    );
  }
});

test("a later withdrawal preserves the one winner even before readback", async () => {
  const { store, authorize } = orderedAttempt();
  await authorize({
    ...store,
    async replace(old, next) {
      assert.equal(await store.replace(old, next), true);
      await suspendAuthorizations(store);
      return true;
    },
  });
  assert.equal((await store.read()).status, "suspended");
  await assert.rejects(authorize());
});

test("a lost suspension response stays blocked and must be reconciled", async () => {
  const { store, authorize } = orderedAttempt();
  await assert.rejects(
    suspendAuthorizations({
      ...store,
      async replace(old, next) {
        await store.replace(old, next);
        throw Error("private diagnostic");
      },
    }),
    { message: "Suspension unverified" },
  );
  await assert.rejects(authorize());
  await suspendAuthorizations(store);
});

test("an isolated on-disk conditional write survives a lost reply and restart", async (t) => {
  // SQLite models one atomic conditional object update. No live storage.
  const { DatabaseSync } = await import("node:sqlite");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "cla-order-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "test.db");
  const { store, authorize } = orderedAttempt();
  const seed = new DatabaseSync(file);
  try {
    seed.exec("CREATE TABLE slot (id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    seed
      .prepare("INSERT INTO slot VALUES (1, ?)")
      .run(JSON.stringify(await store.read()));
  } finally {
    seed.close();
  }
  function connection(work) {
    const db = new DatabaseSync(file, { open: true, readOnly: false });
    try {
      return work(db);
    } finally {
      db.close();
    }
  }
  const disk = {
    async read() {
      return connection((db) =>
        JSON.parse(db.prepare("SELECT body FROM slot WHERE id=1").get().body),
      );
    },
    async replace(old, next) {
      return connection(
        (db) =>
          db
            .prepare("UPDATE slot SET body=? WHERE id=1 AND body=?")
            .run(JSON.stringify(next), JSON.stringify(old)).changes === 1,
      );
    },
  };
  const stale = await disk.read();
  await assert.rejects(
    authorize({
      ...disk,
      async replace(old, next) {
        assert(await disk.replace(old, next));
        throw Error("lost reply");
      },
    }),
  );
  const winner = await disk.read();
  assert.equal(winner.status, "consumed");
  assert.equal(
    await disk.replace(stale, { ...stale, status: "suspended" }),
    false,
  );
  await assert.rejects(orderedAttempt().authorize(disk));
  await suspendAuthorizations(disk);
  assert.deepEqual(await disk.read(), { ...winner, status: "suspended" });
  await assert.rejects(orderedAttempt().authorize(disk));
});
