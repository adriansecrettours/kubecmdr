import "@testing-library/jest-dom/vitest";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Yaml } from "./Yaml";

afterEach(cleanup);

function show(text: string) {
  const { container } = render(<Yaml text={text} />);
  const pre = container.querySelector("pre")!;
  expect(pre.textContent).toBe(text);
  return pre;
}

test("keeps Kubernetes YAML copyable and distinguishes keys, strings and comments", () => {
  const pre = show(
    "\ncontainers:\r\n  - image: registry.test:5000/api:v1.2  # stable\r\n" +
      "    'url: #1': https://example.test/a#section\n" +
      "    \"a\\\"b\": 'it''s # literal'\n    value: <img src=x>\n",
  );
  expect(pre.querySelector("img")).toBeNull();
  for (const key of ["containers", "image", "'url: #1'", '"a\\"b"', "value"]) {
    expect(screen.getByText(key)).toHaveClass("yaml-key");
  }
  for (const value of [
    "registry.test:5000/api:v1.2",
    "https://example.test/a#section",
    "'it''s # literal'",
    "<img src=x>",
  ]) {
    expect(screen.getByText(value)).toHaveClass("yaml-string");
  }
  expect(screen.getByText("-")).toHaveClass("yaml-marker");
  expect(screen.getByText("# stable")).toHaveClass("yaml-comment");
});

test("recognizes scalar types in flow collections without parsing quoted values", () => {
  show(
    'args: [true, "false", null, -2.5e+4, 0, {port: 80, ready: False}, ~, 200m]',
  );
  for (const value of ["true", "null", "False", "~"]) {
    expect(screen.getByText(value)).toHaveClass("yaml-literal");
  }
  for (const value of ["-2.5e+4", "0", "80"]) {
    expect(screen.getByText(value)).toHaveClass("yaml-number");
  }
  expect(screen.getByText("port")).toHaveClass("yaml-key");
  expect(screen.getByText('"false"')).toHaveClass("yaml-string");
  expect(screen.getByText("200m")).toHaveClass("yaml-string");
});

test("treats indented block contents as literal strings until the next sibling", () => {
  show(
    "- script: |- # shell\n    #!/bin/sh\n\n    nested: true\n  message: >\n    count: 42\n- end: 3\n",
  );
  for (const value of ["#!/bin/sh", "nested: true", "count: 42"]) {
    expect(screen.getByText(value)).toHaveClass("yaml-string");
  }
  expect(screen.getByText("# shell")).toHaveClass("yaml-comment");
  expect(screen.getByText("message")).toHaveClass("yaml-key");
  expect(screen.getByText("end")).toHaveClass("yaml-key");
  expect(screen.getByText("3")).toHaveClass("yaml-number");
});

test("preserves literal markup and avoids a large DOM for oversized or dense YAML", () => {
  const { container, rerender } = render(<Yaml text="<img src=x>" />);
  expect(screen.getByText("<img src=x>")).toBeVisible();
  expect(container.querySelector("img")).toBeNull();
  for (const text of [
    "data: " + "x".repeat(512 * 1024),
    "k: 1\n".repeat(10000),
  ]) {
    rerender(<Yaml text={text} />);
    expect(container.querySelector("pre")?.textContent).toBe(text);
    expect(container.querySelector("span")).toBeNull();
  }
});

test("the highlight overlay can preserve the final empty editor line", () => {
  const { container } = render(
    <Yaml text={"value: <img src=x>\n"} trailingLine />,
  );
  expect(container.querySelector("pre")?.textContent).toBe(
    "value: <img src=x>\n\u200b",
  );
  expect(container.querySelector("img")).toBeNull();
});
import { findHits } from "./searchMatches";
test("one occurrence across token boundaries", () => {
  const text = "key: value";
  const hits = findHits(text, "y: v");
  const { container } = render(
    <Yaml text={text} hits={hits} active={hits[0]} />,
  );
  expect(container.querySelector("pre")?.textContent).toBe(text);
  expect(
    Array.from(
      container.querySelectorAll("mark[data-active]"),
      (m) => m.textContent,
    ).join(""),
  ).toBe("y: v");
});
test("dense separated hits preserve full text with bounded initial markup", () => {
  const text = "a ".repeat(10000);
  const hits = findHits(text, "a");
  const { container } = render(
    <Yaml text={text} hits={hits} active={hits.at(-1)} />,
  );
  expect(container.querySelector("pre")?.textContent).toBe(text);
  expect(container.querySelector("mark[data-active]")).toHaveTextContent("a");
  expect(container.querySelectorAll("mark").length).toBeLessThan(1024);
});
