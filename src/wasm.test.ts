// @vitest-environment node
import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import configurationCases from "../fixtures/configuration.json";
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

test("projects configuration columns from the native fixtures", async () => {
  const evaluate = await loadModel(
    await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"),
  );
  for (const { object, cells, secret } of configurationCases) {
    const result = await evaluate({
      state: { generation: null, resourceVersion: null, objects: {} },
      change: {
        type: "snapshot",
        generation: 1,
        resourceVersion: "1",
        objects: [
          {
            ...object,
            metadata: {
              ...("metadata" in object ? object.metadata : {}),
              uid: "1",
              name: "api",
            },
          },
        ],
      },
      query: fixture.query as ModelInput["query"],
    });
    expect(result.rows[0]?.configuration).toEqual({
      cells: cells.map(([label, value]) => ({ label, value })),
      secret,
    });
  }
});

test("projects individual service ports alongside grouped protocol labels", async () => {
  const evaluate = await loadModel(
    await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"),
  );
  const { rows } = await evaluate({
    state: { generation: null, resourceVersion: null, objects: {} },
    change: {
      type: "snapshot",
      generation: 1,
      resourceVersion: "1",
      objects: [
        {
          apiVersion: "v1",
          kind: "Service",
          metadata: { uid: "1", name: "api" },
          spec: {
            ports: [
              { port: 80, nodePort: 30080, targetPort: "http" },
              { port: 80, protocol: "UDP" },
              { port: 443, targetPort: 8443 },
            ],
          },
        },
      ],
    },
    query: fixture.query as ModelInput["query"],
  });
  expect(rows[0]?.service?.ports).toBe("80:30080, 443/TCP, 80/UDP");
  expect(rows[0]?.service?.portEntries).toEqual([
    { port: 80, nodePort: 30080, protocol: "TCP", label: "80:30080/TCP", target: "http" },
    { port: 80, protocol: "UDP", label: "80/UDP", target: null },
    { port: 443, protocol: "TCP", label: "443/TCP", target: "8443" },
  ]);
});
