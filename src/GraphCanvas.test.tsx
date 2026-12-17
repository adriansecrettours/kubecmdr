import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";
import { graphSnapshot } from "./fixtureHost.test-support";
import { GraphCanvas } from "./GraphCanvas";

const viewport = vi.hoisted(() => ({ fitView: vi.fn(), setCenter: vi.fn() }));
vi.mock("@xyflow/react", async (importOriginal) => {
  const flow = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...flow,
    useReactFlow: () => ({ ...flow.useReactFlow(), ...viewport }),
  };
});
const workers: LayoutWorker[] = [];
class LayoutWorker {
  input!: ElkNode;
  onmessage!: (event: { data: ElkNode }) => void;
  onerror!: (event: ErrorEvent) => void;
  postMessage(input: ElkNode) {
    this.input = input;
    workers.push(this);
  }
  terminate() {}
  async finish() {
    this.onmessage({ data: await new ELK().layout(this.input) });
  }
}
beforeEach(() => {
  vi.stubGlobal("Worker", LayoutWorker);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(960);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  workers.length = 0;
});
const props = { kinds: [], onOpen: vi.fn(), snapshot: graphSnapshot };

test("layout_and_filter preserves fit and opens the live Pod by keyboard after health changes", async () => {
  const user = userEvent.setup();
  const healthy = structuredClone(graphSnapshot);
  healthy.nodes[5].node.row.status = "Ready";
  const { container, rerender } = render(
    <GraphCanvas {...props} snapshot={healthy} />,
  );
  await act(() => workers[0].finish());
  await waitFor(() => expect(viewport.fitView).toHaveBeenCalledOnce());
  const toggle = screen.getByRole("button", { name: /Expand Pods × 2/ });
  toggle.focus();
  await user.keyboard("{Enter}");
  await act(() => workers[1].finish());
  expect(screen.getByText("Applied by default/checkout")).toBeVisible();
  expect(container.querySelector(".react-flow__minimap")).toBeTruthy();
  const links = container.querySelectorAll(
    ".react-flow__viewport-portal .react-flow__edge-path",
  );
  expect(links).toHaveLength(7);
  for (const path of links) {
    expect(path.getAttribute("d")).toMatch(/^M[\d.]+,[\d.]+ L/);
    expect(path).toHaveAttribute("marker-end");
  }
  expect(viewport.fitView.mock.calls[0][0].padding).toBeGreaterThan(1);
  expect(
    screen
      .getByText("Unknown", { selector: ".status-badge" })
      .closest("button"),
  ).toHaveClass("external");
  expect(screen.getAllByText("selects", { selector: "text" })).toHaveLength(2);
  expect(
    container.querySelectorAll(".react-flow__edge-path[stroke-dasharray]"),
  ).toHaveLength(4);
  expect(
    container.querySelectorAll(
      ".react-flow__edge-path:not([stroke-dasharray])",
    ),
  ).toHaveLength(3);
  rerender(<GraphCanvas {...props} />);
  const bad = screen.getByRole("button", {
    name: /Pod.*checkout-api-76bf-crash.*CrashLoopBackOff/,
  });
  bad.focus();
  await user.keyboard("{Enter}");
  expect(props.onOpen).toHaveBeenCalledWith(graphSnapshot.nodes[5].node, bad);
  expect(workers).toHaveLength(2);
  expect(viewport.fitView).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: /fit view/i }));
  expect(viewport.fitView).toHaveBeenCalledTimes(2);
});

test("layout_and_filter combines filters without dropping context or re-running ELK", async () => {
  const user = userEvent.setup();
  render(<GraphCanvas {...props} />);
  await act(() => workers[0].finish());
  const search = screen.getByRole("searchbox");
  await user.type(search, "FAul");
  await user.selectOptions(screen.getByLabelText("Kind"), "Pod");
  expect(screen.getByText("2 of 7")).toBeVisible();
  expect(screen.getByText("checkout-config").closest("button")).toHaveClass(
    "dimmed",
  );
  expect(document.querySelector(".react-flow__edge")).toHaveClass("dimmed");
  await user.click(screen.getByRole("button", { name: "Next match" }));
  await act(() => workers[1].finish());
  expect(
    screen.getByText("checkout-api-76bf-ready").closest("button"),
  ).toHaveClass("current");
  await user.click(screen.getByRole("button", { name: "Previous match" }));
  expect(viewport.setCenter).toHaveBeenCalledTimes(2);
  expect(viewport.setCenter.mock.calls[0]).not.toEqual(
    viewport.setCenter.mock.calls[1],
  );
  await user.selectOptions(screen.getByLabelText("Status"), "Ready");
  expect(screen.getByText("1 of 7")).toBeVisible();
  await user.clear(search);
  await user.type(search, "CRASH");
  expect(screen.getByText("0 of 7")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(screen.getByText("7 of 7")).toBeVisible();
  expect(workers).toHaveLength(2);
});

test("layout_and_filter retries errors and ignores late replies while showing full names and reasons", async () => {
  const { rerender } = render(<GraphCanvas {...props} />);
  const next = structuredClone(graphSnapshot);
  const long = "checkout-" + "a".repeat(90);
  const node = next.nodes[0].node;
  node.row.name = long;
  node.row.namespace = null;
  node.reason = "Unavailable";
  next.edges = [];
  rerender(<GraphCanvas {...props} snapshot={next} />);
  act(() => workers[1].onerror(new ErrorEvent("error")));
  await userEvent.click(await screen.findByRole("button", { name: /retry/i }));
  await act(() => workers[2].finish());
  await act(() => workers[0].finish());
  expect(screen.getByText(long)).toHaveAttribute("title", long);
  expect(screen.getByText("Cluster scope")).toBeVisible();
  expect(screen.getByText("Unavailable")).toBeVisible();
  expect(document.querySelectorAll(".react-flow__edge")).toHaveLength(0);
});

test("layout_and_filter keeps an active status visible when the last failed Pod recovers", async () => {
  const { rerender } = render(<GraphCanvas {...props} />);
  await act(() => workers[0].finish());
  const status = screen.getByLabelText("Status");
  await userEvent.selectOptions(status, "CrashLoopBackOff");
  const restored = structuredClone(graphSnapshot);
  restored.nodes[5].node.row.status = "Ready";
  rerender(<GraphCanvas {...props} snapshot={restored} />);
  expect(status).toHaveValue("CrashLoopBackOff");
  expect(screen.getByText("0 of 7")).toBeVisible();
});

test("collapsed groups show failures and subset links, restore focus and preserve expansion", async () => {
  const user = userEvent.setup();
  const { rerender } = render(<GraphCanvas {...props} />);
  await act(() => workers[0].finish());
  const toggle = screen.getByRole("button", { name: /Expand Pods × 2/ });
  expect(toggle).toHaveTextContent("1 failed");
  expect(screen.getByText("reads 1/2")).toBeVisible();
  expect(screen.getAllByText("selects", { selector: "text" })).toHaveLength(1);
  await user.click(toggle);
  await act(() => workers[1].finish());
  rerender(
    <GraphCanvas {...props} snapshot={structuredClone(graphSnapshot)} />,
  );
  const collapse = screen.getByRole("button", { name: /Collapse Pods/ });
  expect(collapse).toHaveTextContent("Collapse");
  expect(collapse.closest(".graph-expanded")).toHaveTextContent("Pods × 2");
  const box = workers[1].input.children?.find((n) =>
    n.id.startsWith(":group/"),
  );
  expect(box?.children?.map((n) => n.id)).toEqual(
    graphSnapshot.nodes.slice(4, 6).map((n) => n.node.row.uid),
  );
  expect(collapse).toHaveFocus();
  await user.keyboard("{Enter}");
  await act(() => workers[2].finish());
  expect(screen.getByRole("button", { name: /Expand Pods/ })).toHaveFocus();
});

test("repeat navigation recenters the only match after panning", async () => {
  const user = userEvent.setup();
  render(<GraphCanvas {...props} />);
  await act(() => workers[0].finish());
  await user.type(screen.getByRole("searchbox"), "crash{Enter}");
  await act(() => workers[1].finish());
  await user.keyboard("{Enter}");
  expect(viewport.setCenter).toHaveBeenCalledTimes(2);
});

test("each expanded box collapses independently with a click", async () => {
  const data = structuredClone(graphSnapshot);
  for (const uid of ["old1", "old2"]) {
    const copy = structuredClone(data.nodes[3]);
    copy.node.row.uid = uid;
    copy.node.row.name = uid;
    copy.scaledDown = true;
    data.nodes.push(copy);
    data.edges.push({ ...data.edges[1], to: uid });
  }
  const user = userEvent.setup();
  render(<GraphCanvas {...props} snapshot={data} />);
  await act(() => workers[0].finish());
  await user.click(screen.getByRole("button", { name: /Expand Pods/ }));
  await act(() => workers[1].finish());
  await user.click(screen.getByRole("button", { name: /Expand Scaled-down/ }));
  await act(() => workers[2].finish());
  expect(document.querySelectorAll(".graph-expanded")).toHaveLength(2);
  await user.click(
    screen.getByRole("button", { name: /Collapse Scaled-down/ }),
  );
  await act(() => workers[3].finish());
  expect(document.querySelectorAll(".graph-expanded")).toHaveLength(1);
  expect(screen.getByRole("button", { name: /Collapse Pods/ })).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Expand Scaled-down/ }),
  ).toHaveFocus();
});
