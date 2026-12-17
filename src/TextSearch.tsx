import {
  useRef,
  useLayoutEffect,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { ChevronUp, ChevronDown, X } from "lucide-react";
import { filterLines, findHits } from "./searchMatches";
import "./TextSearch.css";

type Mode = "find" | "filter";
export function useTextSearch(text: string, base = 0) {
  const [query, update] = useState("");
  const [sensitive, setSensitive] = useState(false);
  const [mode, changeMode] = useState<Mode>("find");
  const [anchor, setAnchor] = useState<number | null>(null);
  const { hits, display, lineCount } = useMemo(() => {
    const all = findHits(text, query, sensitive);
    if (mode === "filter" && query) {
      const filtered = filterLines(text, all);
      return {
        hits: findHits(filtered.text, query, sensitive),
        display: filtered.text,
        lineCount: filtered.count,
      };
    }
    return { hits: all, display: text, lineCount: 0 };
  }, [text, query, sensitive, mode]);
  // An absolute position distinguishes identical lines as the retained window slides.
  const index =
    mode === "filter" || !hits.length
      ? -1
      : anchor === null
        ? 0
        : Math.max(
            0,
            hits.findIndex((hit) => hit.start + base >= anchor),
          );
  const active = hits[index] ?? null;
  const position = active ? base + active.start : null;
  if (position !== anchor) setAnchor(position);
  function setQuery(value: string) {
    update(value);
    setAnchor(null);
  }
  function move(delta: 1 | -1) {
    if (active)
      setAnchor(base + hits[(index + delta + hits.length) % hits.length].start);
  }
  return {
    query,
    sensitive,
    mode,
    hits,
    display,
    lineCount,
    active,
    index,
    position,
    setQuery,
    move,
    clear: () => setQuery(""),
    toggleCase: () => {
      setSensitive(!sensitive);
      setAnchor(null);
    },
    setMode: (value: Mode) => {
      changeMode(value);
      setAnchor(null);
    },
  };
}
export type Search = ReturnType<typeof useTextSearch>;
export function focusSearch(e: KeyboardEvent<HTMLElement>) {
  if (
    e.defaultPrevented ||
    !(e.ctrlKey || e.metaKey) ||
    e.altKey ||
    e.shiftKey ||
    e.key.toLowerCase() !== "f"
  )
    return;
  const field =
    e.currentTarget.querySelector<HTMLInputElement>(".text-search input");
  if (!field || field.closest("[hidden]")) return;
  e.preventDefault();
  field.focus();
  field.select();
}
export function SearchBar({
  search: s,
  logs = false,
}: {
  search: Search;
  logs?: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    const input = field.current!;
    if (!input.closest(".yaml-editor-panel")) return;
    // Native edits to another field share the document undo stack with the
    // draft. Apply ordinary search input without inserting an undo entry.
    function edit(event: InputEvent) {
      if (!event.cancelable || event.isComposing) return;
      let start = input.selectionStart!,
        end = input.selectionEnd!;
      let value = event.data ?? "";
      switch (event.inputType) {
        case "insertText":
        case "insertFromPaste":
          if (event.data === null) return;
          break;
        case "deleteContentBackward":
          if (start === end && start > 0)
            start -= Array.from(input.value.slice(0, start)).pop()!.length;
          break;
        case "deleteContentForward":
          if (start === end && end < input.value.length)
            end += input.value.codePointAt(end)! > 65535 ? 2 : 1;
          break;
        default:
          return;
      }
      event.preventDefault();
      input.setRangeText(value, start, end, "end");
      s.setQuery(input.value);
    }
    input.addEventListener("beforeinput", edit);
    return () => input.removeEventListener("beforeinput", edit);
  }, [s.setQuery]);
  const filter = s.mode === "filter";
  const status = !s.query
    ? ""
    : !s.hits.length
      ? "No matches"
      : filter
        ? s.lineCount + " matching line" + (s.lineCount === 1 ? "" : "s")
        : s.index + 1 + " of " + s.hits.length;
  return (
    <div className="text-search">
      <input
        type="search"
        ref={field}
        aria-label={logs ? "Search logs" : "Search YAML"}
        placeholder="Search…"
        value={s.query}
        onChange={(e) => s.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !["Escape", "Enter"].includes(e.key))
            return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === "Escape") s.clear();
          else if (!filter) s.move(e.shiftKey ? -1 : 1);
        }}
      />
      {logs && (
        <>
          <button
            type="button"
            aria-pressed={!filter}
            onClick={() => s.setMode("find")}
          >
            Find
          </button>
          <button
            type="button"
            aria-pressed={filter}
            onClick={() => s.setMode("filter")}
          >
            Filter
          </button>
        </>
      )}
      <button
        type="button"
        title="Match case"
        aria-label="Match case"
        aria-pressed={s.sensitive}
        onClick={s.toggleCase}
      >
        Aa
      </button>
      <span role="status">{status}</span>
      {!filter && (
        <>
          <button
            type="button"
            aria-label="Previous match"
            disabled={!s.active}
            onClick={() => s.move(-1)}
          >
            <ChevronUp />
          </button>
          <button
            type="button"
            aria-label="Next match"
            disabled={!s.active}
            onClick={() => s.move(1)}
          >
            <ChevronDown />
          </button>
        </>
      )}
      <button
        type="button"
        aria-label="Clear search"
        disabled={!s.query}
        onClick={s.clear}
      >
        <X />
      </button>
    </div>
  );
}
