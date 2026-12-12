import { useCallback, useLayoutEffect, useRef, useState, type RefCallback, type RefObject } from "react";
import { X } from "lucide-react";
import type { Host, ResultOf, Row, View } from "./host";
import { ResizeHandle } from "./ResizeHandle";
import { request } from "./transport";

type Props = { host: Host; view: View; row: Row; close: () => void };
type Disclosure = { key: string; result?: ResultOf<"secretValue">; error?: string };

export function SecretDetails(props: Props) {
  const { view, row } = props;
  const identity = [view.connection, view.generation, row.uid, row.configuration?.secret?.resourceVersion];
  const closeButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  // Ref cleanup runs before React removes the focused control on rotation.
  const trackFocus = useCallback((panel: HTMLElement | null) => {
    if (!panel) return;
    return () => {
      restoreFocus.current = panel.contains(document.activeElement);
    };
  }, []);
  useLayoutEffect(() => {
    closeButton.current?.focus();
  }, [view.connection, view.generation, row.uid]);
  useLayoutEffect(() => {
    if (restoreFocus.current) closeButton.current?.focus();
  }, [row.configuration?.secret?.resourceVersion]);
  return <Panel key={JSON.stringify(identity)} {...props} closeButton={closeButton} trackFocus={trackFocus} />;
}

function Panel({ host, view, row, close, closeButton, trackFocus }: Props & {
  trackFocus: RefCallback<HTMLElement>;
  closeButton: RefObject<HTMLButtonElement | null>;
}) {
  const summary = row.configuration?.secret;
  const { name, namespace, uid } = row;
  const session = host.session?.signal;
  const [disclosure, setDisclosure] = useState<Disclosure>();
  const token = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  function invalidate() {
    token.current++;
    window.clearTimeout(timer.current);
  }
  function hide() {
    invalidate();
    setDisclosure(undefined);
  }
  function dismiss() {
    hide();
    close();
  }
  useLayoutEffect(() => {
    function visibility() {
      if (document.hidden) hide();
    }
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", visibility);
    session?.addEventListener("abort", hide);
    return () => {
      invalidate();
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", visibility);
      session?.removeEventListener("abort", hide);
    };
  }, [session]);

  async function reveal(key: string) {
    if (!summary || document.hidden || session?.aborted) return;
    invalidate();
    const attempt = token.current;
    setDisclosure({ key });
    timer.current = window.setTimeout(hide, 30_000);
    try {
      const result = await request(host, {
        type: "revealSecret", object: { view, name, namespace, uid },
        resourceVersion: summary.resourceVersion, key,
      }, "secretValue");
      if (attempt === token.current) setDisclosure({ key, result });
    } catch {
      if (attempt === token.current) setDisclosure({ key, error: "Could not reveal this key. Check access or refresh." });
    }
  }

  async function copy() {
    if (!disclosure?.result) return;
    const attempt = token.current;
    try {
      await navigator.clipboard.writeText(disclosure.result.value);
    } catch {
      if (attempt === token.current) setDisclosure({ ...disclosure, error: "Could not copy to the clipboard." });
    }
  }

  const count = summary?.keys.length ?? 0;
  return (
    <aside ref={trackFocus} id="resource-details" aria-label="Secret details" onKeyDown={e => {
      if (e.key === "Escape") dismiss();
    }}>
      <ResizeHandle panel="details" />
      <div className="line tabs">
        <span className="secret-identity">{namespace}/{name}</span>
        <button ref={closeButton} className="plain" aria-label="Close details" onClick={dismiss}><X /></button>
      </div>
      <div className="data">
        <div className="secret-summary">{row.configuration?.cells[0]?.value ?? "—"} · {count} {count === 1 ? "key" : "keys"}</div>
        {summary?.keys.map(key => {
          const active = disclosure?.key === key ? disclosure : undefined;
          const result = active?.result;
          const pending = active && !result && !active.error;
          return (
            <div className="secret-key" key={key} role="group" aria-label={key}>
              <strong>{key}</strong>
              <div>
                {result?.encoding === "base64" && <span>Binary (base64)</span>}
                <code>{result?.value ?? "••••••"}</code>
                {active?.error && <p role="alert">{active.error}</p>}
              </div>
              <div className="line">
                <button onClick={result || pending ? hide : () => reveal(key)}>
                  {result ? "Hide" : pending ? "Cancel" : "Reveal"}
                </button>
                {result && <button onClick={copy}>Copy</button>}
              </div>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
