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

import type { LayoutStore } from "./host";

type Panel = "sidebar" | "overlay" | "details";
type Preferences = Partial<Record<Panel, number>>;
const Sizes = createContext<{ sizes: RefObject<Preferences>; layout?: LayoutStore } | null>(null);

// Remain mounted across connections. Only the handles render during a drag.
export function PanelSizes({ children, layout }: { children: ReactNode; layout?: LayoutStore }) {
  const sizes = useRef<Preferences>({});
  return <Sizes value={{ sizes, layout }}>{children}</Sizes>;
}

function sizeKey(panel: Panel) {
  return panel === "details" ? "kubecraft.details.height" : `kubecraft.${panel}.width`;
}

function savedSize(panel: Panel, layout?: LayoutStore) {
  try {
    const value = Number(layout ? layout.values[panel] : localStorage.getItem(sizeKey(panel)));
    if (!Number.isSafeInteger(value) || value <= 0) return;
    if (panel === "details" || value <= 520) return value;
  } catch {
    // Storage may be unavailable in private browsing.
  }
}

export function ResizeHandle({ panel }: { panel: Panel }) {
  const { sizes: preferences, layout } = useContext(Sizes)!;
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; offset: number; changed?: boolean } | null>(null);
  const vertical = panel !== "details";
  const [extent, setExtent] = useState(() =>
    vertical ? window.innerWidth : window.innerHeight,
  );
  const [choice, setChoice] = useState(() =>
    panel in preferences.current
      ? preferences.current[panel]
      : savedSize(panel, layout),
  );

  function release(element: HTMLElement) {
    const pointer = drag.current;
    drag.current = null;
    if (pointer?.changed) layout?.save({ [panel]: preferences.current[panel] ?? null });
    if (pointer && element.hasPointerCapture(pointer.id))
      element.releasePointerCapture(pointer.id);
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
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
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
  const initial = vertical ? 220 : Math.round(extent * 0.43);
  const clamp = (value: number) =>
    Math.min(max, Math.max(min, Math.round(value)));
  const size = clamp(choice ?? initial);

  useLayoutEffect(() => {
    handle.current!.parentElement!.style[vertical ? "width" : "height"] =
      size + "px";
  }, [size, vertical]);

  function resize(value?: number) {
    const next = value === undefined ? undefined : clamp(value);
    preferences.current[panel] = next;
    setChoice(next);
    if (layout) {
      if (drag.current) drag.current.changed = true;
      else layout.save({ [panel]: next ?? null });
      return;
    }
    try {
      const key = sizeKey(panel);
      if (next === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, String(next));
    } catch {
      // The in-memory preference still works for this session.
    }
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
        else if (e.key === (vertical ? "ArrowRight" : "ArrowUp"))
          resize(size + 16);
        else if (e.key === (vertical ? "ArrowLeft" : "ArrowDown"))
          resize(size - 16);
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
        if (drag.current?.id === e.pointerId)
          resize(position(e) + drag.current.offset);
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    />
  );
}
