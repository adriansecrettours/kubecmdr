import test from "node:test";
import assert from "node:assert/strict";
import { approvalWindow, approvalValue } from "./cla-window.mjs";
const tip = "a".repeat(40);
const start = 1800000000000;
const unavailable = { message: "CLA approval window unavailable" };
function fixture() {
  const state = {
    time: start,
    cutoff: start - 1,
    updated: start,
    value: approvalValue(tip, start),
    reads: 0,
  };
  state.read = approvalWindow({
    recoveryCutoff: async () => state.cutoff,
    expected: tip,
    now: () => state.time,
    async get(path) {
      assert.equal(
        path,
        "/repos/dadasco/kubecmdr/environments/cla-reader/variables/CLA_APPROVAL_WINDOW",
      );
      state.reads++;
      return {
        name: "CLA_APPROVAL_WINDOW",
        updated_at: new Date(state.updated).toISOString(),
        value: state.value,
      };
    },
  });
  return state;
}
test("a fresh independent lookup is required every time", async () => {
  const f = fixture();
  assert.equal(await f.read(), tip);
  f.time += 100;
  assert.equal(await f.read(), tip);
  assert.equal(f.reads, 2);
  assert.ok(!f.value.includes(tip));
});
for (const [label, change] of Object.entries({
  missing: (f) => delete f.value,
  suspended: (f) => (f.value = "suspended"),
  rollback: (f) => (f.value = approvalValue("b".repeat(40), start)),
  restoredValue: (f) => {
    f.time += 1000;
    f.updated = f.time;
  },
  renewedSameTip: (f) => (f.value = approvalValue(tip, start)),
  tampered: (f) => (f.value += " "),
  expired: (f) => (f.time += 60000),
  clockRollback: (f) => f.time--,
}))
  test("stop an active evaluation on " + label, async () => {
    const f = fixture();
    const original = f.value;
    await f.read();
    change(f);
    await assert.rejects(f.read(), unavailable);
    f.value = original;
    f.time = start;
    await assert.rejects(f.read(), unavailable);
  });
test("reject a different tip even on the first read", async () => {
  const f = fixture();
  f.value = approvalValue("c".repeat(40), start);
  await assert.rejects(f.read(), unavailable);
});
test("block if a read crosses expiry or fails and never leak the cause", async () => {
  for (const failure of [false, true]) {
    let time = start;
    const read = approvalWindow({
      recoveryCutoff: async () => 1,
      expected: tip,
      now: () => time,
      get: async () => {
        if (failure) throw Error("private diagnostic");
        time += 60000;
        return {
          name: "CLA_APPROVAL_WINDOW",
          updated_at: new Date(start).toISOString(),
          value: approvalValue(tip, start),
        };
      },
    });
    await assert.rejects(read(), unavailable);
  }
});
test("overlapping reads fail closed for both callers", async () => {
  const f = fixture();
  const results = await Promise.allSettled([f.read(), f.read()]);
  assert.deepEqual(
    results.map((r) => r.status),
    ["rejected", "rejected"],
  );
});

test("proof bindings distinguish renewed windows and fail closed after withdrawal", async () => {
  const f = fixture(),
    g = fixture();
  assert.throws(() => fixture().read.binding());
  await f.read();
  await g.read();
  assert.notEqual(f.read.binding(), g.read.binding());
  f.value = "suspended";
  await assert.rejects(f.read());
  assert.throws(() => f.read.binding());
});

test("a locally held binding cannot outlive its original window", async () => {
  const f = fixture();
  await f.read();
  f.time += 60000;
  assert.throws(() => f.read.binding());
  f.time = start;
  await assert.rejects(f.read());
});

test("recovery requires a new window issued strictly after the independent cutoff", async () => {
  for (const cutoff of [undefined, 0, start, start + 1]) {
    const f = fixture();
    f.cutoff = cutoff;
    await assert.rejects(f.read(), unavailable);
  }
  const f = fixture();
  await f.read();
  f.cutoff = start;
  await assert.rejects(f.read(), unavailable);
  f.cutoff = start - 1;
  await assert.rejects(f.read(), unavailable);
  assert.throws(() => f.read.binding(), unavailable);
});

test("recovery starting during a live window read blocks the old value", async () => {
  let cutoff = start - 1;
  const read = approvalWindow({
    expected: tip,
    now: () => start,
    recoveryCutoff: async () => cutoff,
    get: async () => {
      cutoff = start;
      return {
        name: "CLA_APPROVAL_WINDOW",
        value: approvalValue(tip, start),
        updated_at: new Date(start).toISOString(),
      };
    },
  });
  await assert.rejects(read(), unavailable);
});
