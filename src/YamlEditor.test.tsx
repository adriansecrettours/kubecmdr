import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fixtureHost } from "./fixtureHost.test-support";
import type {
  Command,
  FieldDiff,
  Kind,
  ObjectRef,
  Reply,
  ResultOf,
} from "./host";
import { YamlEditor } from "./YamlEditor";

beforeAll(() => {
  // jsdom has no native dialog lifecycle.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
});
afterEach(cleanup);

const kind: Kind = {
  id: "deployments",
  group: "apps",
  version: "v1",
  kind: "Deployment",
  plural: "deployments",
  namespaced: true,
  watchable: true,
  section: "Workloads",
};
const object: ObjectRef = {
  view: { connection: "c1", resource: kind.id, namespace: null, generation: 1 },
  name: "checkout-api",
  namespace: "storefront",
  uid: "u1",
};
const baseline = "spec:\n  replicas: 2\n";
const draft = "spec:\n  replicas: 3\n";
const row: FieldDiff = {
  path: "/spec/replicas",
  before: "2",
  after: "3",
  current: null,
  server: false,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function setup(
  respond: (command: Command) => Reply | Promise<Reply> | undefined,
) {
  const host = fixtureHost();
  const fallback = host.call.getMockImplementation()!;
  const close = vi.fn();
  const finish = vi.fn();
  host.call.mockImplementation(async (command) => {
    if (command.type === "beginYaml")
      return { type: "yamlDraft", edit: "e1", baseline, yaml: baseline };
    return respond(command) ?? fallback(command);
  });
  const props = {
    host,
    object,
    kind,
    cluster: "eu-staging",
    unavailable: false,
    close,
    finish,
  };
  const rendered = render(<YamlEditor {...props} />);
  return { ...rendered, props, user: userEvent.setup(), host, close, finish };
}

const textbox = () => screen.getByRole("textbox", { name: "Deployment YAML" });
const review = () => screen.getByRole("button", { name: "Review changes" });

test("keeps draft through review, conflict and error", async () => {
  let attempts = 0;
  const { host, user } = setup((command) => {
    if (command.type !== "reviewYaml") return;
    if (attempts++)
      throw {
        code: "invalid_yaml",
        message: "Invalid YAML (line 2, column 3).",
      };
    return {
      type: "yamlConflict",
      conflictSet: "c1",
      rows: [{ ...row, current: "4" }],
    };
  });
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Deployment YAML" }),
    {
      target: { value: draft },
    },
  );
  expect(host.call.mock.calls).toEqual([[{ type: "beginYaml", object }]]);
  await user.click(review());
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(screen.getByText("spec.replicas")).toBeVisible();
  expect(screen.getByText("4")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Back to editor" }));
  expect(screen.getByRole("textbox", { name: "Deployment YAML" })).toHaveValue(
    draft,
  );
  expect(host.call).toHaveBeenCalledWith({ type: "backToYaml", edit: "e1" });
  await user.click(review());
  expect(screen.getByRole("alert")).toHaveTextContent("line 2, column 3");
  expect(textbox()).toHaveValue(draft);
  expect(textbox()).toHaveAttribute("aria-invalid", "true");
});

test("sends only the approved review once", async () => {
  const apply = deferred<Reply>();
  const result: ResultOf<"yamlResult"> = {
    type: "yamlResult",
    object: { metadata: { uid: "u1" } },
    yaml: draft,
    written: true,
    adjusted: false,
  };
  const { host, finish, user } = setup((command) => {
    if (command.type === "reviewYaml")
      return { type: "yamlReview", review: "r1", rows: [row] };
    if (command.type === "applyYaml") return apply.promise;
  });
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Deployment YAML" }),
    {
      target: { value: draft },
    },
  );
  await user.click(review());
  const button = screen.getByRole("button", { name: "Apply" });
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(host.call.mock.calls.filter(([c]) => c.type === "applyYaml")).toEqual([
    [{ type: "applyYaml", review: "r1" }],
  ]);
  expect(button).toBeDisabled();
  expect(finish).not.toHaveBeenCalled();
  await act(async () => {
    apply.resolve(result);
  });
  expect(finish).toHaveBeenCalledExactlyOnceWith(result);
});

const localApply = () =>
  screen.getByRole("button", { name: "Apply without preview" });

test("requires a new click for each local review", async () => {
  const local = { type: "yamlReview" as const, localOnly: true, rows: [row] };
  const { host, user } = setup((command) => {
    if (command.type === "reviewYaml")
      return { type: "yamlReview", review: "server", rows: [row] };
    if (command.type !== "applyYaml") return;
    if (command.review === "server") return { ...local, review: "local-2" };
    if (command.review === "local-2") return { ...local, review: "local-3" };
    if (command.review === "local-3")
      return { type: "yamlReview", review: "server-4", rows: [row] };
    return {
      type: "yamlConflict",
      conflictSet: "c1",
      rows: [{ ...row, current: "4" }],
    };
  });
  const input = await screen.findByRole("textbox", { name: "Deployment YAML" });
  fireEvent.change(input, { target: { value: draft } });
  await user.click(review());
  const timestamp = /kubecmdr\.io\/last-edited-at/;
  expect(screen.getByText(timestamp)).toHaveTextContent(
    "Kubernetes API server time",
  );
  const primary = screen.getByRole("button", { name: "Apply" });
  await user.click(primary);
  expect(localApply()).toBe(primary);
  expect(screen.getByText(timestamp)).toHaveTextContent(
    "Kubernetes API server time",
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Local review only. kubecmdr could not verify which server handles this API. Applying sends a live change without a server preview. The server may reject or modify it.",
  );
  const applies = () =>
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml");
  fireEvent.click(primary, { detail: 2 });
  expect(applies()).toStrictEqual([[{ type: "applyYaml", review: "server" }]]);
  await user.click(localApply());
  fireEvent.click(localApply(), { detail: 2 });
  expect(applies()).toStrictEqual([
    [{ type: "applyYaml", review: "server" }],
    [{ type: "applyYaml", review: "local-2", confirmLocal: true }],
  ]);
  await user.click(localApply());
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Apply" }));
  expect(applies().slice(2)).toStrictEqual([
    [{ type: "applyYaml", review: "local-3", confirmLocal: true }],
    [{ type: "applyYaml", review: "server-4" }],
  ]);
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(screen.queryByText(timestamp)).toBeNull();
});

test("clears local approval on Back and on conflict", async () => {
  let n = 0;
  const { user } = setup((command) => {
    if (command.type === "reviewYaml")
      return {
        type: "yamlReview",
        review: "local-" + ++n,
        localOnly: true,
        rows: [row],
      };
    if (command.type === "backToYaml") return { type: "yamlCleared" };
    if (command.type === "applyYaml")
      return {
        type: "yamlConflict",
        conflictSet: "c1",
        rows: [{ ...row, current: "4" }],
      };
  });
  const input = await screen.findByRole("textbox", { name: "Deployment YAML" });
  fireEvent.change(input, { target: { value: draft } });
  await user.click(review());
  await user.click(screen.getByRole("button", { name: "Back to editor" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(textbox()).toHaveValue(draft);
  await user.click(review());
  await user.click(localApply());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("pointer repeats cannot apply a new or changed preview, while keyboard approval works", async () => {
  const { host, user } = setup((command) => {
    if (command.type === "reviewYaml")
      return { type: "yamlReview", review: "first", rows: [row] };
    if (command.type === "applyYaml" && command.review === "first")
      return {
        type: "yamlReview",
        review: "changed",
        rows: [{ ...row, after: "5" }],
      };
    if (command.type === "applyYaml")
      return {
        type: "yamlResult",
        yaml: draft,
        object: {},
        written: true,
        adjusted: false,
      };
  });
  const input = await screen.findByRole("textbox", { name: "Deployment YAML" });
  fireEvent.change(input, { target: { value: draft } });
  const primary = review();
  await user.click(primary);
  expect(primary).toBe(screen.getByRole("button", { name: "Apply" }));
  fireEvent.click(primary, { detail: 2 });
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
  ).toHaveLength(0);

  await user.click(primary);
  expect(screen.getByRole("status")).toHaveTextContent("The preview changed.");
  fireEvent.click(primary, { detail: 2 });
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
  ).toEqual([[{ type: "applyYaml", review: "first" }]]);

  primary.focus();
  await user.keyboard("{Enter}");
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
  ).toEqual([
    [{ type: "applyYaml", review: "first" }],
    [{ type: "applyYaml", review: "changed" }],
  ]);
});

test("uses the current value only for the chosen conflict and requires another review", async () => {
  const resolvedBaseline = "spec:\n  replicas: 4\n";
  const resolvedDraft = resolvedBaseline + "  image: v2\n";
  const { host, user } = setup((command) => {
    if (command.type === "reviewYaml")
      return {
        type: "yamlConflict",
        conflictSet: "c2",
        rows: [
          { ...row, server: true, current: "5" },
          { ...row, path: "/metadata/annotations/a.b~1c~0d", current: null },
        ],
      };
    if (command.type === "acceptYamlCurrent")
      return {
        type: "yamlDraft",
        edit: "e2",
        baseline: resolvedBaseline,
        yaml: resolvedDraft,
      };
  });
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Deployment YAML" }),
    {
      target: { value: draft },
    },
  );
  await user.click(review());
  expect(screen.getByText('metadata.annotations["a.b/c~d"]')).toBeVisible();
  expect(screen.getByText("Kubernetes preview")).toBeVisible();
  expect(screen.getByText("Absent")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Use current value" }));
  expect(host.call).toHaveBeenLastCalledWith({
    type: "acceptYamlCurrent",
    edit: "e1",
    conflictSet: "c2",
    index: 1,
  });
  expect(textbox()).toHaveValue(resolvedDraft);
  await user.click(review());
  expect(host.call).toHaveBeenLastCalledWith({
    type: "reviewYaml",
    edit: "e2",
    yaml: resolvedDraft,
  });
});

test("supports indentation, aligned scrolling, and keyboard discard confirmation", async () => {
  const { user, close, container } = setup(() => undefined);
  const input = (await screen.findByRole("textbox", {
    name: "Deployment YAML",
  })) as HTMLTextAreaElement;
  expect(input).toHaveFocus();
  input.setSelectionRange(baseline.length, baseline.length);
  await user.keyboard("{Tab}image: v2{Enter}next");
  expect(input).toHaveValue(baseline + "  image: v2\n  next");
  fireEvent.scroll(input, { target: { scrollTop: 23, scrollLeft: 36 } });
  expect(container.querySelector(".yaml-editor-paint > div")).toHaveStyle({
    transform: "translate(-36px, -23px)",
  });
  await user.keyboard("{Shift>}{Tab}{/Shift}");
  expect(input).not.toHaveFocus();
  fireEvent(
    input.closest("dialog")!,
    new Event("cancel", { cancelable: true }),
  );
  expect(
    screen.getByRole("dialog", { name: "Discard your changes?" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Keep editing" }));
  expect(input).toHaveValue(baseline + "  image: v2\n  next");
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  await user.click(screen.getByRole("button", { name: "Discard changes" }));
  expect(close).toHaveBeenCalledOnce();
});

test("requires explicit approval of server adjustments and a fresh review after unknown outcome", async () => {
  const { host, user } = setup((command) => {
    if (command.type === "reviewYaml")
      return { type: "yamlReview", review: "old", rows: [row] };
    if (command.type === "applyYaml" && command.review === "old")
      return {
        type: "yamlReview",
        review: "new",
        rows: [
          row,
          {
            ...row,
            server: true,
            path: "/spec/image",
            before: null,
            after: "<img src=x>",
          },
        ],
      };
    if (command.type === "applyYaml")
      throw { code: "outcomeUnknown", message: "The result is unknown." };
  });
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Deployment YAML" }),
    {
      target: { value: draft },
    },
  );
  await user.click(review());
  await user.click(screen.getByRole("button", { name: "Apply" }));
  expect(screen.getByText("Additional server changes")).toBeVisible();
  expect(screen.getByText("<img src=x>")).toBeVisible();
  expect(document.querySelector("img")).toBeNull();
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
  ).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "Apply" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/outcome is unknown/i);
  expect(textbox()).toHaveValue(draft);
  expect(review()).toBeEnabled();
});

test("an unknown Apply with a cleared edit preserves a copyable draft and directs a fresh read", async () => {
  let reviewed = false;
  const { host, user } = setup((command) => {
    if (command.type === "reviewYaml") {
      if (reviewed)
        throw {
          code: "editExpired",
          message: "This edit is no longer active.",
        };
      reviewed = true;
      return { type: "yamlReview", review: "r1", rows: [row] };
    }
    if (command.type === "applyYaml")
      throw new Error("Connection interrupted.");
  });
  const input = (await screen.findByRole("textbox", {
    name: "Deployment YAML",
  })) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: draft } });
  await user.click(review());
  await user.click(screen.getByRole("button", { name: "Apply" }));
  expect(screen.getByRole("alert")).toHaveTextContent(/outcome is unknown/i);
  await user.click(review());
  expect(screen.getByRole("alert")).toHaveTextContent(
    /outcome is unknown.*reopen edit yaml/i,
  );
  expect(review()).toBeDisabled();
  expect(input).toHaveAttribute("readonly");
  input.focus();
  input.select();
  expect((await user.copy())?.getData("text/plain")).toBe(draft);
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
  ).toHaveLength(1);
});

test("an unconfirmed conflict resolution blocks review of the old draft", async () => {
  const { host, user } = setup((command) => {
    if (command.type === "reviewYaml")
      return {
        type: "yamlConflict",
        conflictSet: "c1",
        rows: [{ ...row, current: "4" }],
      };
    if (command.type === "acceptYamlCurrent") throw new Error("Reply lost.");
  });
  const input = (await screen.findByRole("textbox", {
    name: "Deployment YAML",
  })) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: draft } });
  await user.click(review());
  await user.click(screen.getByRole("button", { name: "Use current value" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    /resolution could not be confirmed.*reopen edit yaml/i,
  );
  expect(input).toHaveValue(draft);
  expect(review()).toBeDisabled();
  await user.click(review());
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "reviewYaml"),
  ).toHaveLength(1);
});

test("marks the surviving line at a deletion-only boundary", async () => {
  const { container } = setup(() => undefined);
  const input = await screen.findByRole("textbox", { name: "Deployment YAML" });
  fireEvent.change(input, { target: { value: "spec:\n" } });
  expect(container.querySelector(".yaml-editor-line.dirty")).toHaveTextContent(
    "2",
  );
});

test("keeps an unavailable target's draft and ignores its pending review", async () => {
  const pending = deferred<Reply>();
  const { props, user, rerender, finish } = setup((command) =>
    command.type === "reviewYaml" ? pending.promise : undefined,
  );
  fireEvent.change(
    await screen.findByRole("textbox", { name: "Deployment YAML" }),
    {
      target: { value: draft },
    },
  );
  await user.click(review());
  rerender(<YamlEditor {...props} unavailable />);
  await act(async () => {
    pending.resolve({ type: "yamlReview", review: "stale", rows: [row] });
  });
  expect(textbox()).toHaveValue(draft);
  expect(review()).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(finish).not.toHaveBeenCalled();
});

test("shows an unknown Apply outcome after the target becomes unavailable", async () => {
  const pending = deferred<Reply>();
  const { host, props, user, rerender, finish } = setup((command) => {
    if (command.type === "reviewYaml")
      return { type: "yamlReview", review: "r1", rows: [row] };
    if (command.type === "applyYaml") return pending.promise;
  });
  const input = (await screen.findByRole("textbox", {
    name: "Deployment YAML",
  })) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: draft } });
  await user.click(review());
  await user.click(screen.getByRole("button", { name: "Apply" }));
  rerender(<YamlEditor {...props} unavailable />);
  await act(async () => {
    pending.reject({
      code: "outcomeUnknown",
      message: "Kubernetes may have applied the patch.",
    });
  });
  expect(screen.getByRole("alert")).toHaveTextContent(/outcome is unknown/i);
  expect(textbox()).toHaveValue(draft);
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(review()).toBeDisabled();
  input.focus();
  input.select();
  expect((await user.copy())?.getData("text/plain")).toBe(draft);
  expect(
    host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
  ).toEqual([[{ type: "applyYaml", review: "r1" }]]);
  expect(finish).not.toHaveBeenCalled();
});

test.each([false, true])(
  "expired approval preserves the draft and can be reviewed again (localOnly=%s)",
  async (localOnly) => {
    let reviews = 0;
    const { host } = setup((command) => {
      if (command.type === "reviewYaml")
        return {
          type: "yamlReview",
          ...(localOnly && { localOnly }),
          review: "r" + ++reviews,
          rows: [row],
        };
    });
    const input = await screen.findByRole("textbox", {
      name: "Deployment YAML",
    });
    fireEvent.change(input, { target: { value: draft } });
    vi.useFakeTimers();
    try {
      await act(async () => {
        fireEvent.click(review());
      });
      expect(
        localOnly
          ? localApply()
          : screen.getByRole("button", { name: "Apply" }),
      ).toBeEnabled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      });
      expect(screen.getByRole("alert")).toHaveTextContent(/review expired/i);
      expect(textbox()).toHaveValue(draft);
      await act(async () => {
        fireEvent.click(review());
      });
      expect(
        localOnly
          ? localApply()
          : screen.getByRole("button", { name: "Apply" }),
      ).toBeEnabled();
      expect(
        host.call.mock.calls.filter(([cmd]) => cmd.type === "reviewYaml"),
      ).toHaveLength(2);
      expect(
        host.call.mock.calls.filter(([cmd]) => cmd.type === "applyYaml"),
      ).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

test("cleans up an abandoned draft and removes unload protection", async () => {
  const { host, unmount } = setup(() => undefined);
  const input = await screen.findByRole("textbox", { name: "Deployment YAML" });
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
  fireEvent.change(input, { target: { value: draft } });
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(false);
  unmount();
  expect(
    window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
  ).toBe(true);
  expect(host.call).toHaveBeenLastCalledWith({
    type: "cancelYaml",
    edit: "e1",
  });
});

test("restores trigger focus after leaving the editor", async () => {
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  try {
    const { user, rerender, close } = setup(() => undefined);
    await screen.findByRole("textbox", { name: "Deployment YAML" });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(close).toHaveBeenCalledOnce();
    rerender(<></>);
    expect(trigger).toHaveFocus();
  } finally {
    trigger.remove();
  }
});
test("find unsaved text without changing draft or calling host", async () => {
  const { host, user, close } = setup(() => undefined);
  const input = await screen.findByRole("textbox", { name: "Deployment YAML" });
  const value = baseline + "\n# LOCAL-only";
  fireEvent.change(input, { target: { value } });
  const calls = host.call.mock.calls.length;
  fireEvent.keyDown(input, { key: "f", ctrlKey: true });
  const field = screen.getByRole("searchbox");
  expect(field).toHaveFocus();
  await user.keyboard("local-only{Enter}");
  expect(screen.getByText("1 of 1")).toBeVisible();
  fireEvent.change(input, {
    target: { value: value.replace("LOCAL-only", "removed") },
  });
  expect(screen.getByText("No matches")).toBeVisible();
  fireEvent.change(input, { target: { value } });
  await user.keyboard("{Escape}");
  expect(textbox()).toBe(input);
  expect(input).toHaveValue(value);
  expect(close).not.toHaveBeenCalled();
  expect(host.call).toHaveBeenCalledTimes(calls);
});

test("ordinary search typing bypasses the document undo stack", async () => {
  setup(() => undefined);
  const field = await screen.findByRole("searchbox");
  const event = new InputEvent("beforeinput", {
    inputType: "insertText",
    data: "kind",
    bubbles: true,
    cancelable: true,
  });
  fireEvent(field, event);
  expect(event.defaultPrevented).toBe(true);
  expect(field).toHaveValue("kind");
  expect(textbox()).toHaveValue(baseline);
});
