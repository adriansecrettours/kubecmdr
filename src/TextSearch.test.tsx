import "@testing-library/jest-dom/vitest";
import { useLayoutEffect } from "react";
import { afterEach, test, expect } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchBar, useTextSearch } from "./TextSearch";
afterEach(cleanup);
function Harness() {
  return <SearchBar search={useTextSearch("A a\na")} logs />;
}
test("empty, absent and case-sensitive", async () => {
  const user = userEvent.setup();
  render(<Harness />);
  const field = screen.getByRole("searchbox");
  await user.type(field, "a");
  await user.click(screen.getByRole("button", { name: "Match case" }));
  expect(screen.getByText("1 of 2")).toBeVisible();
  await user.type(field, "z");
  expect(screen.getByRole("button", { name: "Next match" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});
test("scoped Find and Filter", async () => {
  // Harness renders SearchBar with logs and useTextSearch("A a\na")
  const user = userEvent.setup();
  render(<Harness />);
  const field = screen.getByRole("searchbox");
  await user.type(field, "a");
  expect(screen.getByRole("status")).toHaveTextContent("1 of 3");
  await user.keyboard("{Shift>}{Enter}{/Shift}");
  expect(screen.getByText("3 of 3")).toBeVisible();
  await user.keyboard("{Enter}");
  expect(screen.getByText("1 of 3")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Filter" }));
  expect(field).toHaveValue("a");
  expect(screen.getByText("2 matching lines")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Next match" })).toBeNull();
});

test("YAML search protects the draft undo stack from the first input", () => {
  const first = new InputEvent("beforeinput", {
    inputType: "insertText",
    data: "kind",
    bubbles: true,
    cancelable: true,
  });
  function Editor() {
    // Exercise the first committed frame, before passive effects run.
    useLayoutEffect(() => {
      screen.getByRole("searchbox").dispatchEvent(first);
    }, []);
    return (
      <div className="yaml-editor-panel">
        <SearchBar search={useTextSearch("kind: Deployment")} />
      </div>
    );
  }
  render(<Editor />);
  expect(first.defaultPrevented).toBe(true);
  expect(screen.getByRole("searchbox")).toHaveValue("kind");
});
