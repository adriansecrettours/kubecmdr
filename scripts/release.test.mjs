import assert from "node:assert/strict";
import { test } from "node:test";
import { checkRelease } from "./release.mjs";

const history = "## [0.1.0] - 2026-12-12\n- Mac app shipped.";
const pending = "## Unreleased\n- Improved logs.\n";
const entry = "## [0.2.1] - 2026-12-13\n- Faster Pod logs.\n";
function snapshot(version, changelog) {
  return {
    npm: version,
    lock: version,
    lockRoot: version,
    cargo: version,
    cargoLock: version,
    tauri: version,
    changelog,
  };
}
const base = snapshot("0.2.0", pending + history);
const head = snapshot("0.2.1", pending + entry + history);
test("untagged baseline and version bump", () => {
  assert.deepEqual(checkRelease(base, base, {}), []);
  assert.deepEqual(checkRelease(base, head, { visible: true }), []);
});
for (const field of [
  "npm",
  "lock",
  "lockRoot",
  "cargo",
  "cargoLock",
  "tauri",
]) {
  test(field + " drift", () =>
    assert.match(
      checkRelease(base, { ...head, [field]: "0.1.0" }, {}).join("\n"),
      new RegExp(field, "i"),
    ),
  );
}
test("reject downgrades and invalid versions", () => {
  for (const version of ["0.1.9", "v0.2.1", "0.02.1"])
    assert.ok(
      checkRelease(
        base,
        snapshot(version, head.changelog.replace("0.2.1", version)),
        {},
      ).length,
    );
});
test("reject missing, reused, duplicate, empty, placeholder and invalid entries", () => {
  for (const bad of [
    "",
    entry + entry,
    entry.split("- Faster")[0],
    entry.replace("Faster Pod logs.", "TBD."),
    entry.replace("Faster Pod logs.", "<!-- todo -->"),
    entry.replace("12-13", "02-30"),
    entry.replace("0.2.1", "0.3.0"),
  ]) {
    assert.ok(
      checkRelease(base, { ...head, changelog: pending + bad + history }, {})
        .length,
      bad,
    );
  }
  assert.ok(
    checkRelease({ ...base, changelog: head.changelog }, head, {}).length,
  );
});
test("documented corrections only change prose", () => {
  const edit = { ...base, changelog: base.changelog.replace("Mac", "macOS") };
  assert.ok(checkRelease(base, edit, {}).length);
  const correction = "Correct platform name";
  assert.deepEqual(checkRelease(base, edit, { correction }), []);
  for (const changelog of [
    pending,
    base.changelog.replace("12-12", "12-11"),
    base.changelog.replace("0.1.0", "0.1.1"),
  ]) {
    assert.ok(
      checkRelease(base, { ...base, changelog }, { correction }).length,
    );
  }
  assert.ok(checkRelease(base, edit, { visible: true, correction }).length);
});
test("visible changes need new notes", () => {
  assert.ok(checkRelease(base, base, { visible: true }).length);
  assert.ok(
    checkRelease(
      base,
      { ...base, changelog: "## Unreleased\n" + history },
      { visible: true },
    ).length,
  );
  assert.deepEqual(
    checkRelease(
      base,
      { ...base, changelog: pending + "- Added a filter.\n" + history },
      { visible: true },
    ),
    [],
  );
});
test("tags require matching version, main ancestry and dated entry even for baseline", () => {
  const options = { tag: "v0.2.0", onMain: true };
  assert.ok(checkRelease(base, base, options).length);
  const ready = {
    ...base,
    changelog: head.changelog.replace("0.2.1", "0.2.0"),
  };
  assert.deepEqual(checkRelease(base, ready, options), []);
  assert.ok(checkRelease(base, ready, { ...options, onMain: false }).length);
  assert.ok(checkRelease(base, ready, { ...options, tag: "v0.2.1" }).length);
});
test("comment-only edits do not count as user-facing notes", () => {
  assert.ok(
    checkRelease(
      base,
      { ...base, changelog: pending + "<!-- internal -->\n" + history },
      { visible: true },
    ).length,
  );
});
test("handles valid SemVer build metadata", () => {
  const candidate = snapshot(
    "0.2.1+build.2",
    head.changelog.replace("0.2.1", "0.2.1+build.2"),
  );
  assert.deepEqual(checkRelease(base, candidate, {}), []);
});
test("visible changes require substantive additions or revisions", () => {
  const previous = {
    ...base,
    changelog: pending + "- Added filters.\n" + history,
  };
  const check = (notes) =>
    checkRelease(
      previous,
      { ...base, changelog: "## Unreleased\n" + notes + "\n" + history },
      { visible: true },
    );
  for (const notes of [
    "- Improved logs.",
    "* **Improved** logs!\n* Added [filters](url).",
    "- Added filters.\n- Improved logs.",
    "- Improved logs.\n- Added filters.\n- Improved logs.",
  ]) {
    assert.match(check(notes).join("\n"), /Unreleased/, notes);
  }
  assert.deepEqual(check("- Improved live logs.\n- Added filters."), []);
});
test("formatting changes alone do not count", () => {
  assert.match(
    checkRelease(
      base,
      { ...base, changelog: base.changelog.replace("logs", "**logs**") },
      { visible: true },
    ).join("\n"),
    /Unreleased/,
  );
});
test("empty markup cannot stand in for dated notes", () => {
  for (const markup of [
    "<div></div>",
    "<span>&nbsp;</span>",
    "<script>hidden</script>",
    "<strong>TBD</strong>",
  ]) {
    const changelog = head.changelog.replace("Faster Pod logs.", markup);
    assert.match(
      checkRelease(base, { ...head, changelog }).join("\n"),
      /Missing release notes/,
      markup,
    );
  }
});
test("historical releases keep their sequence even with reviewed corrections", () => {
  const reordered = { ...head, changelog: pending + history + "\n" + entry };
  for (const options of [{}, { correction: "Correct spelling" }])
    assert.match(checkRelease(head, reordered, options).join("\n"), /order/);
});

test("structural CI defers prose authorization while enforcing historical dates", () => {
  const options = { structureOnly: true };
  assert.deepEqual(
    checkRelease(
      base,
      { ...base, changelog: base.changelog.replace("Mac", "macOS") },
      options,
    ),
    [],
  );
  assert.ok(
    checkRelease(
      base,
      { ...base, changelog: base.changelog.replace("12-12", "12-11") },
      options,
    ).length,
  );
});

test("a missing base history always blocks release validation", () => {
  const candidate = snapshot(
    "0.2.0",
    pending + entry.replace("0.2.1", "0.2.0") + history,
  );
  for (const changelog of [undefined, "", "  ", "# No release history"]) {
    for (const options of [
      {},
      { structureOnly: true },
      { correction: "Restore history" },
    ])
      assert.match(
        checkRelease({ ...base, changelog }, candidate, options).join("\n"),
        /base changelog/,
      );
  }
});
