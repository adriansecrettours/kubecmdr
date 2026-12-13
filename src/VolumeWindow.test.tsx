import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { VolumeWindow } from "./VolumeWindow";
import type { Frame, VolumeStatus } from "./host";
import { fixtureHost } from "./fixtureHost.test-support";

afterEach(cleanup);

function windowHost(phase: VolumeStatus["phase"] = "ready", remaining = 120) {
  const host = fixtureHost();
  const closed = new AbortController();
  host.call.mockImplementation(async (cmd) => {
    if (cmd.type === "claimVolume")
      return { type: "volumeClaimed", handle: cmd.ticket + "-handle" };
    if (cmd.type === "extendVolume") throw new Error("Job patch denied");
    if (cmd.type === "endVolume")
      return {
        type: "volumeEnded",
        cleanup: { type: "pending", namespace: "default", name: "job-1" },
      };
    throw new Error(cmd.type);
  });
  let finish!: (reason: string) => void;
  const terminal = new Promise<string>((resolve) => {
    finish = resolve;
  });
  let release!: () => void;
  const late = new Promise<void>((resolve) => {
    release = resolve;
  });
  host.subscribe.mockImplementation(async function* (req): AsyncGenerator<Frame> {
    const base = { sequence: 1, generation: 1, subscription: "test" };
    if (req.type === "volumeStatus") {
      const status = { phase, remaining, cleanup: null, reason: null };
      yield { ...base, payload: { type: "volumeStatus", status } };
      const reason = await terminal;
      yield {
        ...base,
        sequence: 2,
        payload: { type: "volumeStatus", status: { ...status, phase: "ended", reason } },
      };
    } else if (req.type === "volumeRead") {
      if (req.action === "list") {
        yield {
          ...base,
          payload: {
            type: "volumeRead",
            result: {
              type: "listing",
              partial: true,
              entries: [
                { name: "link.txt", kind: "link", bytes: 3, modified: 0 },
                { name: "live", kind: "regular", bytes: 1024, modified: 0 },
                { name: "delayed", kind: "regular", bytes: 1024, modified: 0 },
              ],
            },
          },
        };
      } else {
        if (req.path === "/delayed") await late;
        yield {
          ...base,
          payload: {
            type: "volumeRead",
            result: {
              type: "text",
              text: req.path === "/delayed" ? "late preview" : "private",
              truncated: true,
            },
          },
        };
      }
    } else throw new Error(req.type);
  });
  return {
    ...host,
    finish,
    release,
    closed,
    volumeClosed: closed.signal,
    volumeInfo: {
      cluster: "prod",
      namespace: "default",
      claim: "orders",
      canExtend: true,
      temporaryClaim: false,
    },
  };
}
async function tree() {
  const files = within(await screen.findByLabelText("File tree"));
  await files.findByText("live");
  return files;
}
test("volume_browser shows link metadata only, truncation and denied extension until expiry", async () => {
  const host = windowHost();
  render(<VolumeWindow host={host} ticket="a" />);
  const files = await tree();
  expect(screen.getByText("Read-only")).toBeVisible();
  expect(screen.getByText(/expires soon/i)).toBeVisible();
  expect(screen.queryByText(/calculate/i)).toBeNull();
  expect(screen.getAllByText(/partial listing/i).length).toBeGreaterThan(0);
  fireEvent.click(files.getByText("link.txt"));
  expect(screen.getByText(/link · 3 B/)).toBeVisible();
  expect(host.subscribe).toHaveBeenCalledTimes(2);
  fireEvent.click(files.getByText("live"));
  expect(await screen.findByText(/Preview truncated/)).toBeVisible();
  fireEvent.click(screen.getByText("Extend"));
  expect(await screen.findByText(/Job patch denied/)).toBeVisible();
  expect(screen.getByText("private")).toBeVisible();
  host.finish("Volume session expired.");
  expect(await screen.findByText(/Volume session expired/)).toBeVisible();
  expect(screen.queryByText("private")).toBeNull();
  expect(await screen.findByText(/default\/job-1/)).toBeVisible();
});
test("volume_browser aborts previews across sessions and drops bytes on parent loss", async () => {
  const host = windowHost();
  host.volumeInfo.canExtend = false;
  const view = render(<VolumeWindow host={host} ticket="a" />);
  fireEvent.click((await tree()).getByText("delayed"));
  const [req, signal] = host.subscribe.mock.calls.at(-1)!;
  expect(req).toEqual({
    type: "volumeRead",
    handle: "a-handle",
    action: "preview",
    path: "/delayed",
  });
  view.rerender(<VolumeWindow host={host} ticket="b" />);
  expect(signal.aborted).toBe(true);
  fireEvent.click((await tree()).getByText("live"));
  await act(async () => host.release());
  expect(screen.queryByText("late preview")).toBeNull();
  expect(screen.getByText("private")).toBeVisible();
  expect(screen.queryByText("Extend")).toBeNull();
  act(() => host.closed.abort());
  expect(screen.queryByText("private")).toBeNull();
  expect(await screen.findByText(/default\/job-1/)).toBeVisible();
});
test("volume_browser allows startup cancellation before reads", async () => {
  const host = windowHost("scheduling");
  render(<VolumeWindow host={host} ticket="a" />);
  await screen.findByText(/scheduling/i);
  fireEvent.click(screen.getByText("Cancel"));
  expect(host.call).toHaveBeenCalledWith({ type: "endVolume", handle: "a-handle" });
  expect(host.subscribe).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/default\/job-1/)).toBeVisible();
});
test("volume_browser names both resources when temporary claim cleanup is pending", async () => {
  const host = windowHost("starting");
  host.volumeInfo.temporaryClaim = true;
  render(<VolumeWindow host={host} ticket="a" />);
  await screen.findByText(/Preparing temporary PVC/);
  await waitFor(() => expect(host.subscribe).toHaveBeenCalled());
  fireEvent.click(screen.getByText("Cancel"));
  expect(await screen.findByText(/Job and PVC named default\/job-1/)).toBeVisible();
});
test("volume_browser preserves concrete 90s failure details", async () => {
  const host = windowHost("mounting");
  render(<VolumeWindow host={host} ticket="a" />);
  await screen.findByText(/mounting/i);
  host.finish("Helper did not start in 90 seconds. Check volume mounts.");
  expect(await screen.findByText(/90 seconds/)).toBeVisible();
  expect(screen.queryByLabelText("File tree")).toBeNull();
});
