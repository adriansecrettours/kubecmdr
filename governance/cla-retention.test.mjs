import test from "node:test";
import assert from "node:assert/strict";
import { retireEvidence } from "./cla-retention.mjs";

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
  return { objects, run, store };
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
