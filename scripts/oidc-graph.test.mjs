import test from "node:test";
import assert from "node:assert/strict";
import { reviewGraph } from "../scripts/restrictions.mjs";

const mac = "aarch64-apple-darwin";
const before =
  "e7e28d558ba8b7ac74c66f4bec22cfd1ec9f415bc18dc9a48f36be4766aa9385";
const after =
  "ae1513413c33cd554ceb469f93905c28ed5f7baf6c604ef7781d0461c8731016";
const lock = "a0c5be918c6d81b8a7018d3aa16a70c3e114c3e69f48a06b9df4dc007aa3aaf1";
const pins = "ea9fbc73910437f65c96b442f036d533ff33209b3fc6214c79974b4d58fc52aa";

test("the OIDC transition permits only the reviewed Mac source inputs", () => {
  const values = [mac, before, after, [], () => [lock, pins]];
  reviewGraph(...values);
  reviewGraph(mac, before, before, []);
  for (const [i, value] of [
    [0, "x86_64-pc-windows-msvc"],
    [1, "unknown"],
    [2, "unknown"],
    [3, [{ target: mac }]],
    [4, () => ["changed", pins]],
    [4, () => [lock, "changed"]],
  ]) {
    const changed = [...values];
    changed[i] = value;
    assert.throws(() => reviewGraph(...changed), /unreviewed/);
  }
  assert.throws(
    () => reviewGraph(mac, after, before, [], values[4]),
    /unreviewed/,
  );
});
