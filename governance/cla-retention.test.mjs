import test from "node:test";
import assert from "node:assert/strict";
import { retireEvidence, reconcileRemoval } from "./cla-retention.mjs";

const day = 86400000;
const now = Date.UTC(2026, 11, 17);
const digest = "f".repeat(64);
const record = "v1/acceptance/" + digest;
const marker = "v1/blocked/" + digest;
function fixture(overrides = {}) {
  const objects = new Map([
    [record, "original"],
    [marker, "block"],
  ]);
  const decision = {
    digest,
    recordVersion: "original",
    blockVersion: "block",
    kind: "unused",
    since: now - 30 * day,
    hold: false,
    reliedOn: false,
    backupsCleared: true,
    replayClosed: true,
    ...overrides,
  };
  const store = {
    async head(k) {
      return objects.get(k) ?? null;
    },
    async removeIfMatch(k, version) {
      assert.equal(objects.get(k), version);
      objects.delete(k);
    },
  };
  const run = () => retireEvidence(store, decision, now);
  return {
    objects,
    run,
    store,
    reconcile: () => reconcileRemoval(store, decision, now),
  };
}
test("remove only unused or released evidence after review, leaving the block in place", async () => {
  for (const kind of ["unused", "reliance-ended"]) {
    const { run, objects } = fixture({ kind });
    await run();
    assert.deepEqual([...objects.keys()], [marker]);
  }
});
test("require an existing block, a settled decision and a safe object key", async () => {
  for (const override of [
    { hold: true },
    { hold: undefined },
    { reliedOn: true },
    { kind: "unknown" },
    { since: now + 1 },
    { blockVersion: "different" },
    { recordVersion: "different" },
    { since: 0 },
    { digest: "../other" },
    { digest: [digest] },
  ]) {
    const { run, objects } = fixture(override);
    await assert.rejects(run);
    assert.equal(objects.size, 2);
  }
  const { run, objects } = fixture();
  objects.delete(marker);
  await assert.rejects(run);
  assert.ok(objects.has(record));
});
test("never release a marker early or while evidence could return", async () => {
  for (const override of [
    {},
    { replayClosed: false },
    { backupsCleared: false },
    { since: now - day + 1 },
  ]) {
    const { run, objects } = fixture({
      kind: "marker",
      since: now - day,
      ...override,
    });
    await assert.rejects(run);
    objects.delete(record);
    if (Object.keys(override).length) await assert.rejects(run);
    else await run();
    assert.equal(objects.has(marker), !!Object.keys(override).length);
  }
});
test("stop on unavailable evidence or incomplete removal", async () => {
  for (const action of ["head", "removeIfMatch"]) {
    const { run, store } = fixture();
    store[action] = async () => undefined;
    await assert.rejects(run);
  }
});

test("the deadline allows earlier removal and flags overdue cleanup", async () => {
  for (const days of [1, 30, 31]) {
    const { run } = fixture({ since: now - days * day });
    assert.deepEqual(await run(), { overdue: days > 30 });
  }
});

test("reconcile lost deletion responses without retrying either operation", async () => {
  for (const kind of ["unused", "reliance-ended", "marker"]) {
    const { run, objects, store, reconcile } = fixture({ kind });
    if (kind === "marker") objects.delete(record);
    let writes = 0;
    store.removeIfMatch = async (key) => {
      writes++;
      objects.delete(key);
      throw Error("lost response");
    };
    assert.equal(await reconcile(), "unchanged");
    await assert.rejects(run);
    assert.equal(await reconcile(), "removed");
    assert.equal(writes, 1);
  }
});

test("reconciliation rejects drift, missing blocks, holds and read failures privately", async () => {
  for (const kind of ["unused", "marker"]) {
    for (const fault of ["record", "block", "hold", "read", "race"]) {
      const { objects, store, reconcile } = fixture({
        kind,
        hold: fault === "hold",
      });
      if (kind === "marker") objects.delete(record);
      if (fault === "record") objects.set(record, "restored");
      if (fault === "block") objects.set(marker, "other");
      if (fault === "read")
        store.head = async () => {
          throw Error("private path");
        };
      if (fault === "race") {
        const head = store.head;
        let calls = 0;
        store.head = async (key) => (++calls > 2 ? "other" : head(key));
      }
      await assert.rejects(reconcile, {
        message: "CLA retention review required",
      });
    }
  }
  const { objects, reconcile } = fixture();
  objects.clear();
  await assert.rejects(reconcile);
});

test("stop before removing evidence if the block changes during preflight", async () => {
  const { store, objects, run } = fixture();
  const head = store.head;
  store.head = async (key) => {
    if (key === record) objects.set(marker, "replacement");
    return head(key);
  };
  await assert.rejects(run);
  assert.ok(objects.has(record));
});

test("decision deletion cannot target acceptance or erase its independent block", async () => {
  const target = "v1/decisions/" + digest,
    block = "v1/withdrawn/" + digest;
  const f = fixture({ kind: "decision-unused" });
  f.objects.set(target, "original");
  await assert.rejects(f.run);
  assert.ok(f.objects.has(record));
  f.objects.set(block, "block");
  await f.run();
  assert.deepEqual([...f.objects.keys()], [record, marker, block]);
  assert.equal(await f.reconcile(), "removed");
  f.objects.set(target, "restored");
  await assert.rejects(f.reconcile);
});
test("a decision marker survives restores and outstanding backup copies", async () => {
  for (const mode of ["restored", "backup", "cleared"]) {
    const f = fixture({
      kind: "decision-marker",
      backupsCleared: mode !== "backup",
    });
    const block = "v1/withdrawn/" + digest;
    f.objects.set(block, "block");
    if (mode === "restored")
      f.objects.set("v1/decisions/" + digest, "restored");
    if (mode === "cleared") await f.run();
    else await assert.rejects(f.run);
    assert.equal(f.objects.has(block), mode !== "cleared");
    assert.ok(f.objects.has(marker));
  }
});
