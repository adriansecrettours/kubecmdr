import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Metadata } from "./Metadata";

afterEach(cleanup);

test("groups sorted metadata pairs, retaining empty values and literal markup", () => {
  const markup = '<a href="https://example.test">docs</a>';
  render(
    <Metadata
      metadata={{
        annotations: { owner: "ops", docs: markup },
        labels: { zone: "", "app.kubernetes.io/name": "api" },
      }}
    />,
  );
  expect(screen.getByRole("heading", { name: "Labels 2" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Annotations 2" })).toBeVisible();
  expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
    "app.kubernetes.io/name",
    "zone",
    "docs",
    "owner",
  ]);
  expect(
    screen.getAllByRole("definition").map((value) => value.textContent),
  ).toEqual(["api", "Empty", markup, "ops"]);
  expect(screen.queryByRole("link")).toBeNull();
});

test("missing and malformed maps stay empty without inventing entries", () => {
  const { rerender } = render(<Metadata metadata={{}} />);
  expect(screen.getByRole("heading", { name: "Labels 0" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Annotations 0" })).toBeVisible();
  rerender(
    <Metadata metadata={{ labels: ["bad"], annotations: { bad: {} } }} />,
  );
  expect(screen.queryByRole("term")).toBeNull();
});

test("only mounts a formatted configuration while expanded", async () => {
  const user = userEvent.setup();
  const key = "kubectl.kubernetes.io/last-applied-configuration";
  const name = "a".repeat(150);
  render(
    <Metadata
      metadata={{ annotations: { [key]: `{"metadata":{"name":"${name}"}}\n` } }}
    />,
  );
  expect(screen.getByText(key)).toBeVisible();
  expect(screen.queryByText(new RegExp(name))).toBeNull();
  const toggle = screen.getByRole("button", {
    name: new RegExp(key),
    expanded: false,
  });
  await user.click(toggle);
  expect(screen.getByText(new RegExp(name)).textContent).toBe(
    `{\n  "metadata": {\n    "name": "${name}"\n  }\n}`,
  );
  await user.click(toggle);
  expect(screen.queryByText(new RegExp(name))).toBeNull();
});

test("preserves multiline text and long malformed JSON", async () => {
  const user = userEvent.setup();
  const message = "{invalid\n  entry\n".repeat(100);
  render(
    <Metadata
      metadata={{ annotations: { message, note: "line one\n  line two" } }}
    />,
  );
  expect(screen.getByText(/line one/).textContent).toBe("line one\n  line two");
  await user.click(screen.getByRole("button", { name: /message/ }));
  expect(screen.getByText(/invalid/).textContent).toBe(message);
});

test("expanding a configuration never rounds a large numeric ID", async () => {
  const user = userEvent.setup();
  const key = "kubectl.kubernetes.io/last-applied-configuration";
  render(
    <Metadata
      metadata={{ annotations: { [key]: '{"id":9007199254740993}' } }}
    />,
  );
  await user.click(screen.getByRole("button", { name: /configuration/ }));
  expect(screen.getByText(/9007199254740993/)).toBeVisible();
});

test("bounds large lists until more entries are requested", async () => {
  const user = userEvent.setup();
  const labels = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [`key-${i}`, "api"]),
  );
  render(<Metadata metadata={{ labels }} />);
  expect(screen.getByRole("heading", { name: "Labels 100" })).toBeVisible();
  expect(screen.queryByText("key-99")).toBeNull();
  await user.click(screen.getByRole("button", { name: /more labels/i }));
  expect(screen.getByText("key-99")).toBeVisible();
});

test("deeply nested annotations expand as original text without excessive indentation", async () => {
  const user = userEvent.setup();
  const deep = "[".repeat(100) + "0" + "]".repeat(100);
  render(<Metadata metadata={{ annotations: { deep } }} />);
  await user.click(screen.getByRole("button", { name: /deep/ }));
  expect(screen.getByText(/^\[+/).textContent === deep).toBe(true);
});
