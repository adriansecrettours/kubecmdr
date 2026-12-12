// @vitest-environment node
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import fixture from "../fixtures/parity.json";
import type { Change, ModelInput, ModelResult } from "./host";
import { loadModel } from "./wasm";

test("matches native view results for the same change sequence", async () => {
  const evaluate = await loadModel(
    await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"),
  );
  const query = fixture.query as ModelInput["query"];
  let result: ModelResult = {
    state: { generation: null, resourceVersion: null, objects: {} },
    rows: [],
  };
  for (const change of fixture.changes as Change[]) {
    result = await evaluate({ state: result.state, change, query });
  }
  expect(result.state.resourceVersion).toBe("rv-end");
  expect(result.rows).toEqual(fixture.expectedRows);
  expect(result.rows.map((row) => row.uid)).toEqual(["new", "other"]);
  const filtered = await evaluate({
    state: result.state,
    change: null,
    query: { ...query, namespace: "tools" },
  });
  expect(filtered.rows).toEqual(fixture.expectedRows.slice(1));
});
