import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContainerIndicators, podCell } from "./PodCells";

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

it("keeps the original sort value when rendering interactive ports", () => {
  const values = {
    ports: "80/TCP, 53/UDP",
    cpu: null,
    memory: null,
    controlledBy: null,
  };
  const scales = { cpu: 1, memory: 1 };
  expect(podCell(values, "ports", scales)).toBe("80/TCP, 53/UDP");
  render(
    <>{podCell(values, "ports", scales, <button>80/TCP → :51001</button>)}</>,
  );
  expect(screen.getByRole("button").textContent).toBe("80/TCP → :51001");
  expect(values.ports).toBe("80/TCP, 53/UDP");
});
