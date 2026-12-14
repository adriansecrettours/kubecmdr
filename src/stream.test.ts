import { routesFrame,routesRequest } from "./fixtureHost.test-support";
import { fluxRequest, fluxFrame, graphRequest, graphFrame } from "./fixtureHost.test-support";
// @vitest-environment node
import { readFile } from "node:fs/promises";
import { loadModel } from "./wasm";
import { webHost } from "./web";
import { expect, it, vi } from "vitest";
import { decode, subscribe } from "./stream";

function body(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}
const encode = (s: string) => new TextEncoder().encode(s);
it("decodes split UTF-8 and discards a partial final frame", async () => {
  const bytes = encode('{"text":"ready ✓"}\n{"text":');
  const split = bytes.indexOf(0xe2) + 1;
  const decoded = [];
  let resyncRequested = false;
  try {
    for await (const frame of decode(
      body(bytes.slice(0, split), bytes.slice(split)),
    ))
      decoded.push(frame);
  } catch (e) {
    resyncRequested = e instanceof Error && e.message.includes("resync");
  }
  expect(decoded[0]).toEqual({ text: "ready ✓" });
  expect(decoded).toHaveLength(1);
  expect(resyncRequested).toBe(true);
});
const request = {
  type: "view",
  view: { generation: 7, connection: "a", namespace: null, resource: "r" },
} as const;
const frame = (sequence: number, type: string) =>
  JSON.stringify({
    sequence,
    generation: 7,
    subscription: "s",
    payload:
      type === "end"
        ? { type }
        : { type: "change", change: { type, generation: 7 } },
  }) + "\n";
it.each([
  request,
  { ...request, type: "namespaces" as const, namespaces: ["dev", "qa"] },
])(
  "reconnects $type after gaps or transport loss and requires a fresh snapshot",
  async (subscription) => {
    const responses = [
      frame(1, "snapshot") + frame(3, "upsert"),
      frame(1, "upsert"),
      frame(1, "snapshot"),
      frame(1, "snapshot") + frame(2, "end"),
    ];
    const frames = [];
    for await (const f of subscribe(
      subscription,
      new AbortController().signal,
      async () => body(encode(responses.shift()!)),
      0,
    ))
      frames.push(f);
    expect(responses).toHaveLength(0);
    expect(
      frames.map((f) =>
        f.payload.type === "change" ? f.payload.change.type : f.payload.type,
      ),
    ).toEqual([
      "snapshot",
      "status",
      "status",
      "snapshot",
      "status",
      "snapshot",
      "end",
    ]);
    expect(frames.map((f) => f.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  },
);

it("stops a log stream on interruption without replaying it", async () => {
  let opens = 0;
  const iterator = subscribe(
    {
      type: "podLogs",
      object: { view: request.view, uid: "x", name: "pod", namespace: null },
      container: "main",
      follow: true,
    },
    new AbortController().signal,
    async () => {
      opens++;
      return body(encode('{"resync":true}\n'));
    },
  );
  await expect(iterator.next()).rejects.toThrow("resync");
  expect(opens).toBe(1);
});

it("cancels the reader on return", async () => {
  let closed = false;
  const iterator = subscribe(
    request,
    new AbortController().signal,
    async () =>
      new ReadableStream({
        start(c) {
          c.enqueue(encode(frame(1, "snapshot")));
        },
        cancel() {
          closed = true;
        },
      }),
  );
  await iterator.next();
  await iterator.return(undefined);
  expect(closed).toBe(true);
});

it("signals expiry without reconnecting", async () => {
  let expired = false;
  const iterator = subscribe(
    request,
    new AbortController().signal,
    async () => body(encode('{"expired":true}\n')),
    0,
    () => {
      expired = true;
    },
  );
  await expect(iterator.next()).rejects.toThrow("expired");
  expect(expired).toBe(true);
});
it("cancels a silent stream after the heartbeat deadline", async () => {
  let closed = false;
  const data = new ReadableStream<Uint8Array>({
    cancel() {
      closed = true;
    },
  });
  expect((await decode(data, 1).next()).done).toBe(true);
  expect(closed).toBe(true);
});

it("sends tab credentials in same-origin headers and closes on 401", async () => {
  await loadModel(await readFile("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"));
  const expired = vi.fn();
  const host = await webHost({
    headers: { "x-kubecmdr-csrf": "test", "x-kubecmdr-tab": "tab" },
    expired,
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({ type: "sources", accounts: [], sources: [] }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal("fetch", fetch);
  try {
    await host.call({ type: "sources" });
    const [path, opts] = fetch.mock.calls[0];
    expect(path).toBe("/api/v1/call");
    expect(opts).toMatchObject({
      method: "POST",
      body: '{"type":"sources"}',
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
    });
    expect(new Headers(opts?.headers).get("x-kubecmdr-tab")).toBe("tab");
    const iterator = host
      .subscribe(request, new AbortController().signal)
      [Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(true);
    expect(
      new Headers(fetch.mock.calls[1][1]?.headers).get("x-kubecmdr-csrf"),
    ).toBe("test");
    expect(expired).toHaveBeenCalledTimes(1);
    await expect(host.call({ type: "sources" })).rejects.toThrow(
      "Session ended",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reports an oversized snapshot without retrying the same view", async () => {
  const error = {
    code: "snapshotTooLarge",
    message: "Select a narrower namespace.",
    retryable: false,
  };
  const open = vi.fn(async () =>
    body(encode(JSON.stringify({ error }) + "\n")),
  );
  const iterator = subscribe(request, new AbortController().signal, open, 0);
  await expect(iterator.next()).rejects.toEqual(error);
  expect(open).toHaveBeenCalledTimes(1);

  for (const packet of ["oversize", "oversize\n"]) {
    await expect(decode(body(encode(packet)), 60000, 5).next()).rejects.toThrow(
      "namespace",
    );
  }
});

it("receives an Info snapshot without accepting resource frames in its place", async () => {
  const info = {
    type: "clusterInfo",
    view: { generation: 7, connection: "a" },
  } as const;
  const wire =
    JSON.stringify({
      generation: 7,
      sequence: 1,
      subscription: "s",
      payload: {
        type: "clusterInfo",
        nodes: [],
        metricsError: null,
        nodesError: null,
      },
    }) + "\n";
  const read = (line: string) =>
    subscribe(
      info,
      new AbortController().signal,
      async () => body(encode(line)),
      0,
    );
  const feed = read(wire);
  expect((await feed.next()).value?.payload.type).toBe("clusterInfo");
  await feed.return(undefined);
  await expect(read(frame(1, "snapshot")).next()).rejects.toThrow("resync");
});

it("accepts only Pod metrics snapshots for the selected generation", async () => {
  const pod = {
    type: "podMetrics",
    object: { view: request.view, uid: "u", name: "p", namespace: "default" },
  } as const;
  const read = (type: string, generation = 7) =>
    subscribe(
      pod,
      new AbortController().signal,
      async () =>
        body(
          encode(
            JSON.stringify({
              generation,
              sequence: 1,
              subscription: "s",
              payload: {
                type,
                containers: [],
                timestamp: null,
                partial: false,
              },
            }) + "\n",
          ),
        ),
      0,
    );
  for (const feed of [
    read("clusterInfo"),
    read("podMetrics", 8),
    read("change"),
  ])
    await expect(feed.next()).rejects.toThrow("resync");
  const valid = read("podMetrics");
  expect((await valid.next()).value?.payload.type).toBe("podMetrics");
  await valid.return(undefined);
});

it("validates the history snapshot and generation for GKE cluster and Pod feeds", async () => {
  const view = request.view;
  const object = { view, name: "api", uid: "u", namespace: "dev" };
  for (const req of [
    { type: "clusterHistory", view },
    { type: "podHistory", object },
  ] as const) {
    const read = (type: string, generation = view.generation as number) =>
      subscribe(req, new AbortController().signal, async () =>
        body(
          encode(
            JSON.stringify({
              generation,
              sequence: 1,
              subscription: "s",
              payload: { type, end: 60000, points: [], partial: false },
            }) + "\n",
          ),
        ),
      );
    await expect(read("metricHistory", 8).next()).rejects.toThrow("resync");
    await expect(read("podMetrics").next()).rejects.toThrow("resync");
    const valid = read("metricHistory");
    expect((await valid.next()).value?.payload.type).toBe("metricHistory");
    await valid.return(undefined);
  }
});

it("rejects stale file generations", async () => {
  const files = {
    type: "podFiles",
    object: { view: request.view, uid: "u", name: "p", namespace: "default" },
    container: "worker",
    path: "/",
    action: "list",
  } as const;
  const results: unknown[] = [];
  for (const [generation, type] of [[6, "podFiles"], [7, "podMetrics"]] as const) {
    const packet = {
      generation,
      sequence: 1,
      subscription: "s",
      payload: { type, result: { type: "listing", entries: [], partial: false } },
    };
    const read = async () => {
      for await (const f of subscribe(files, new AbortController().signal, async () =>
        body(encode(JSON.stringify(packet) + "\n")),
      )) results.push(f.payload);
    };
    await expect(read()).rejects.toThrow("resync");
  }
  expect(results).toEqual([]);
});

it("accepts one workloads snapshot for the requested generation followed by end", async () => {
  const view = { generation: 7, connection: "a" };
  const read = (type: string, generation = 7, second = frame(2, "end")) =>
    subscribe(
      { type: "workloads", view },
      new AbortController().signal,
      async () =>
        body(
          encode(
            JSON.stringify({
              generation,
              sequence: 1,
              subscription: "s",
              payload: { type, charts: [], allocations: {} },
            }) +
              "\n" +
              second,
          ),
        ),
    );
  await expect(read("workloads", 6).next()).rejects.toThrow("resync");
  await expect(read("clusterInfo").next()).rejects.toThrow("resync");
  const extra = read("workloads", 7, frame(2, "snapshot"));
  await extra.next();
  await expect(extra.next()).rejects.toThrow("resync");
  const valid = read("workloads");
  expect((await valid.next()).value?.payload.type).toBe("workloads");
  expect((await valid.next()).value?.payload.type).toBe("end");
  expect((await valid.next()).done).toBe(true);
});

it("pins handle-only volume streams to their first generation without replay", async () => {
  const request = { type: "volumeStatus", handle: "private" } as const;
  const packet = (sequence: number, generation: number) =>
    JSON.stringify({
      sequence,
      generation,
      subscription: "s",
      payload: { type: "volumeStatus", status: { phase: "ready" } },
    }) + "\n";
  const open = vi.fn(async () => body(encode(packet(1, 7) + packet(2, 8))));
  const iterator = subscribe(request, new AbortController().signal, open);
  await expect(iterator.next()).resolves.toMatchObject({
    value: { generation: 7 },
  });
  await expect(iterator.next()).rejects.toThrow("resync");
  expect(open).toHaveBeenCalledTimes(1);
});

it("delivers volume reads without an object view and drops stale frames", async () => {
  const { payloads } = await import("./transport");
  const request = {
    type: "volumeRead",
    handle: "private",
    action: "list",
    path: "/",
  } as const;
  const result = { type: "listing", entries: [], partial: false } as const;
  const wire = [{ type: "volumeRead", result }, { type: "end" }]
    .map(
      (payload, i) =>
        JSON.stringify({
          sequence: i + 1,
          generation: 7,
          subscription: "s",
          payload,
        }) + "\n",
    )
    .join("");
  const frames: import("./host").Frame[] = [];
  for await (const frame of subscribe(
    request,
    new AbortController().signal,
    async () => body(encode(wire)),
  ))
    frames.push(frame);
  const responses = payloads(
    {
      call: vi.fn(),
      evaluate: vi.fn(),
      subscribe: async function* () {
        yield frames[0];
        yield { ...frames[0], generation: 8, sequence: 2 };
        yield frames[1];
      },
    },
    request,
    new AbortController().signal,
  );
  await expect(responses.next()).resolves.toMatchObject({
    value: { type: "volumeRead", result },
  });
  await expect(responses.next()).resolves.toMatchObject({
    value: { type: "end" },
  });
});

it("flux lifecycle checks generation, snapshot type and terminal frame", async () => {
  const read = (first: unknown, second: unknown) =>
    subscribe(fluxRequest, new AbortController().signal, async () =>
      body(
        encode([first, second].map((x) => JSON.stringify(x) + "\n").join("")),
      ),
    );
  const end = { ...fluxFrame, sequence: 2, payload: { type: "end" } };
  await expect(
    read({ ...fluxFrame, generation: 6 }, end).next(),
  ).rejects.toThrow("resync");
  await expect(
    read({ ...fluxFrame, payload: { type: "end" } }, end).next(),
  ).rejects.toThrow("resync");
  const duplicate = read(fluxFrame, { ...fluxFrame, sequence: 2 });
  await duplicate.next();
  await expect(duplicate.next()).rejects.toThrow("resync");
});

it("validates pod usage snapshots against the active generation", async () => {
  const view = { generation: 7, connection: "a", resource: "pods", namespace: null };
  const read = (generation: number, type = "podUsage") => subscribe(
    { type: "podUsage", view }, new AbortController().signal,
    async () => body(encode(JSON.stringify({
      generation, sequence: 1, subscription: "s", payload: { type, samples: [] }
    }) + "\n" + frame(2, "end"))),
  );
  await expect(read(6).next()).rejects.toThrow("resync");
  await expect(read(7, "podMetrics").next()).rejects.toThrow("resync");
  expect((await read(7).next()).value?.payload.type).toBe("podUsage");
});

it("routes lifecycle checks generation, snapshot type and terminal frame", async () => {
  const read = (first: unknown, second: unknown) =>
    subscribe(routesRequest, new AbortController().signal, async () =>
      body(
        encode([first, second].map((x) => JSON.stringify(x) + "\n").join("")),
      ),
    );
  const end = { ...routesFrame, sequence: 2, payload: { type: "end" } };
  await expect(
    read({ ...routesFrame, generation: 6 }, end).next(),
  ).rejects.toThrow("resync");
  await expect(
    read({ ...routesFrame, payload: { type: "end" } }, end).next(),
  ).rejects.toThrow("resync");
  const duplicate = read(routesFrame, { ...routesFrame, sequence: 2 });
  await duplicate.next();
  await expect(duplicate.next()).rejects.toThrow("resync");
});

it.each([
  ["EOF", ""],
  ["resync", '{"resync":true}\n'],
  ["expired", '{"expired":true}\n'],
])("shell_never_reopens after web %s", async (reason, tail) => {
  const shell = {
    type: "podShell",
    object: { view: request.view, name: "api", uid: "old", namespace: "dev" },
    container: "main",
  } as const;
  const ready = { generation: 7, sequence: 1, subscription: "shell", payload: { type: "shellReady" } };
  const open = vi.fn(async () => body(encode(JSON.stringify(ready) + "\n" + tail)));
  const expire = vi.fn();
  const stream = subscribe(shell, new AbortController().signal, open, 0, expire);
  expect((await stream.next()).value).toEqual(ready);
  if (reason === "EOF") expect((await stream.next()).done).toBe(true);
  else await expect(stream.next()).rejects.toThrow();
  expect(open).toHaveBeenCalledTimes(1);
  expect(expire).toHaveBeenCalledTimes(reason === "expired" ? 1 : 0);
});

it("cancels a browser shell stream while waiting for ready", async () => {
  const controller = new AbortController();
  const cancel = vi.fn();
  const open = vi.fn(async () => new ReadableStream<Uint8Array>({ cancel }));
  const stream = subscribe({
    type: "podShell",
    object: { view: request.view, name: "api", uid: "old", namespace: "dev" },
    container: "main",
  }, controller.signal, open);
  const pending = stream.next();
  controller.abort();
  expect((await pending).done).toBe(true);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("graph transport rejects wrong generation, payload, duplicate snapshot and missing end", async () => {
  const read = (...frames: unknown[]) =>
    subscribe(graphRequest, new AbortController().signal, async () =>
      body(encode(frames.map((x) => JSON.stringify(x) + "\n").join(""))),
    );
  await expect(read({ ...graphFrame, generation: 6 }).next()).rejects.toThrow("resync");
  await expect(read(fluxFrame).next()).rejects.toThrow("resync");
  for (const stream of [read(graphFrame), read(graphFrame, { ...graphFrame, sequence: 2 })]) {
    expect((await stream.next()).value).toEqual(graphFrame);
    await expect(stream.next()).rejects.toThrow("resync");
  }
});
