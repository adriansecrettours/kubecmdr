import { useEffect, useRef, useState } from "react";
import { ContainerSelect } from "./PodFiles";
import type { Host, ObjectRef } from "./host";
import { message, payloads } from "./transport";
const limit = 1024 * 1024;
const wrapKey = "kubecraft.logs.wrap";
export function tail(value: string) {
  // Count a running partial line as one. Preserve the final newline if present.
  let i = value.endsWith("\n") ? value.length - 1 : value.length;
  for (let n = 0; n < 2000; n++) {
    if (i <= 0) {
      i = -1;
      break;
    }
    i = value.lastIndexOf("\n", i - 1);
  }
  const lines = value.slice(i + 1);
  if (lines.length <= limit / 3) return lines;
  const bytes = new TextEncoder().encode(lines);
  if (bytes.length <= limit) return lines;
  let start = bytes.length - limit;
  while ((bytes[start] & 192) === 128) start++;
  return new TextDecoder().decode(bytes.subarray(start));
}
export function Logs({
  host,
  object,
  names,
  initialContainer,
  initialPrevious = false,
}: {
  host: Host;
  object: ObjectRef;
  names: string[];
  initialContainer?: string;
  initialPrevious?: boolean;
}) {
  const [choice, setContainer] = useState(initialContainer ?? names[0]);
  const [previous, setPrevious] = useState(initialPrevious);
  const container = names.includes(choice) ? choice : names[0];
  const [follow, setFollow] = useState<boolean | null>(false);
  const [wrap, setWrap] = useState(() => {
    try {
      return localStorage.getItem(wrapKey) !== "false";
    } catch {
      return true;
    }
  });
  function toggleWrap() {
    setWrap(!wrap);
    try {
      localStorage.setItem(wrapKey, String(!wrap));
    } catch {
      // Keep the current view usable when storage is blocked.
    }
  }
  if (!container) return <p>No containers found.</p>;
  function switchMode(next: boolean) {
    if (previous !== next) {
      setPrevious(next);
      setFollow(false);
    }
  }
  return (
    <div className="log" data-wrap={wrap}>
      <div className="line">
        <ContainerSelect
          names={names}
          container={container}
          setContainer={(name) => {
            setContainer(name);
            setFollow(false);
          }}
        />
        <button aria-pressed={!previous} onClick={() => switchMode(false)}>
          Current
        </button>
        <button aria-pressed={previous} onClick={() => switchMode(true)}>
          Previous instance
        </button>
        <button
          disabled={previous}
          onClick={() => setFollow(follow ? null : true)}
        >
          {follow ? "Stop" : "Follow"}
        </button>
        <button aria-pressed={wrap} onClick={toggleWrap}>
          Wrap lines
        </button>
        <small>Starts with the last 200 lines</small>
      </div>
      <LogStream
        key={container + ":" + previous}
        {...{ host, object, container, previous, follow, setFollow }}
      />
    </div>
  );
}
function LogStream({
  host,
  object,
  container,
  previous,
  follow,
  setFollow,
}: {
  host: Host;
  object: ObjectRef;
  container: string;
  previous: boolean;
  follow: boolean | null;
  setFollow: (value: boolean | null) => void;
}) {
  const [output, setOutput] = useState("");

  const [error, setError] = useState("");
  const log = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (follow === null) return;
    const c = new AbortController();
    const { signal } = c;
    setOutput("");
    setError("");
    async function read(follow: boolean) {
      try {
        for await (const p of payloads(
          host,
          {
            type: "podLogs",
            object,
            container,
            follow,
            ...(previous ? { previous: true } : {}),
          },
          signal,
        )) {
          if (signal.aborted) return;
          if (p.type === "log") setOutput((value) => tail(value + p.chunk));
        }
      } catch (e) {
        if (!signal.aborted) setError(message(e));
      } finally {
        if (!signal.aborted) setFollow(null);
      }
    }
    void read(follow);
    return () => c.abort();
  }, [host, object, container, follow, previous, setFollow]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [output]);
  return (
    <>
      {" "}
      {error && <p role="alert">{error}</p>}
      <pre ref={log}>
        {output ||
          (!error &&
            (follow === null ? "No log output." : "Waiting for logs…"))}
      </pre>
    </>
  );
}
