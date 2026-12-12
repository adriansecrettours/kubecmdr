import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContainerIndicators } from "./PodCells";

afterEach(cleanup);

it("moves the focused tooltip with its pod when usage sorting reorders rows", () => {
  const rows = (names: string[]) =>
    names.map((name) => (
      <div key={name}>
        <ContainerIndicators
          containers={[
            {
              name,
              role: "app",
              state: "ready",
              reason: null,
              restarts: 0,
              running: true,
            },
          ]}
        />
      </div>
    ));
  const { rerender } = render(<>{rows(["api", "worker"])}</>);
  const icon = screen.getByLabelText(/^api/);
  let y = 50;
  vi.spyOn(icon, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(10, y, 17, 17),
  );
  act(() => icon.focus());
  expect(screen.getByRole("tooltip").style.top).toBe("72px");
  y = 80;
  rerender(<>{rows(["worker", "api"])}</>);
  expect(screen.getByRole("tooltip").style.top).toBe("102px");
});
