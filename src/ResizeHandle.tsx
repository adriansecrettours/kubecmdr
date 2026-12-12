import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

type Panel = "sidebar" | "overlay" | "details";
type Preferences = Partial<Record<Panel, number>>;
const Sizes = createContext<RefObject<Preferences> | null>(null);

// Remain mounted across connections. Only the handles render during a drag.
export function PanelSizes({ children }: { children: ReactNode }) {
  const sizes = useRef<Preferences>({});
  return <Sizes value={sizes}>{children}</Sizes>;
}

export function ResizeHandle({ panel }: { panel: Panel }) {
  const preferences = useContext(Sizes)!;
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const vertical = panel !== "details";
  const [extent, setExtent] = useState(() => (vertical ? window.innerWidth : window.innerHeight));
  const [choice, setChoice] = useState(() => preferences.current[panel]);

  function release(element: HTMLElement) {
    const pointer = drag.current;
    drag.current = null;
    if (pointer && element.hasPointerCapture(pointer.id)) element.releasePointerCapture(pointer.id);
  }

  useLayoutEffect(() => {
    const element = handle.current!;
    const container = element.parentElement!.parentElement!;
    function measure() {
      setExtent(
        vertical
          ? container.clientWidth || window.innerWidth
          : container.clientHeight || window.innerHeight,
      );
    }
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(container);
    if (!observer) window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener("resize", measure);
      release(element);
    };
  }, [vertical]);

  // Keep the full toolbar on one line and at least 120px of rows above Details.
  const limit = panel === "sidebar" ? extent - 660 : Math.floor(extent * 0.85);
  const max = Math.max(0, vertical ? Math.min(520, limit) : extent - 160);
  const min = Math.min(160, max);
  const initial = vertical ? (panel === "overlay" ? 220 : 188) : Math.round(extent * 0.43);
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
  const size = clamp(choice ?? initial);

  useLayoutEffect(() => {
    handle.current!.parentElement!.style[vertical ? "width" : "height"] = size + "px";
  }, [size, vertical]);

  function resize(value?: number) {
    const next = value === undefined ? undefined : clamp(value);
    preferences.current[panel] = next;
    setChoice(next);
  }
  function position(e: PointerEvent) {
    return vertical ? e.clientX : -e.clientY;
  }
  function stop(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id === e.pointerId) release(e.currentTarget);
  }
  const label = vertical ? "Resize sidebar" : "Resize details";
  return (
    <div
      ref={handle}
      className="resize-handle"
      role="separator"
      tabIndex={0}
      aria-label={label}
      title={label + " · Double-click to reset"}
      aria-controls={vertical ? "resource-sidebar" : "resource-details"}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      aria-valuetext={size + " pixels"}
      onKeyDown={(e) => {
        if (e.key === "Home") resize(min);
        else if (e.key === "End") resize(max);
        else if (e.key === (vertical ? "ArrowRight" : "ArrowUp")) resize(size + 16);
        else if (e.key === (vertical ? "ArrowLeft" : "ArrowDown")) resize(size - 16);
        else return;
        e.preventDefault();
      }}
      onDoubleClick={() => resize()}
      onPointerDown={(e) => {
        if (e.button !== 0 || drag.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
        drag.current = { id: e.pointerId, offset: size - position(e) };
      }}
      onPointerMove={(e) => {
        if (drag.current?.id === e.pointerId) resize(position(e) + drag.current.offset);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    />
  );
}
