import {
  SearchBar,
  useTextSearch,
  focusSearch,
  type Search,
} from "./TextSearch";
import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ListPlus, Pencil, Server } from "lucide-react";
import type { Host, Kind, ObjectRef, ResultOf } from "./host";
import { message, request } from "./transport";
import { Yaml } from "./Yaml";
import { YamlReview } from "./YamlReview";
import "./YamlEditor.css";

type Props = {
  host: Host;
  object: ObjectRef;
  kind: Kind;
  cluster: string;
  unavailable: boolean;
  close: () => void;
  finish: (result: ResultOf<"yamlResult">) => void;
  dismissGuard?: RefObject<((proceed: () => void) => void) | null>;
};
type Preview = ResultOf<"yamlReview"> | ResultOf<"yamlConflict">;
type Outcome = Preview | ResultOf<"yamlResult">;
type Pending = "review" | "back" | "resolve" | "apply";
const MAX_DRAFT_BYTES = 1024 * 1024;
const REVIEW_LIFETIME = 5 * 60 * 1000;

function errorCode(error: unknown) {
  return error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

const REOPEN_GUIDANCE =
  "Copy your draft for reference, then close and reopen Edit YAML to read the current resource.";

function DraftInput({
  search,
  label,
  baseline,
  draft,
  invalidLine,
  disabled,
  hidden,
  describedBy,
  input,
  change,
}: {
  search: Search;
  label: string;
  baseline: string;
  draft: string;
  invalidLine: number | undefined;
  disabled: boolean;
  hidden: boolean;
  describedBy: string;
  input: RefObject<HTMLTextAreaElement | null>;
  change: (draft: string) => void;
}) {
  const [viewport, setViewport] = useState({
    top: 0,
    left: 0,
    height: 600,
    lineHeight: 23,
  });
  const lines = useMemo(() => draft.split("\n"), [draft]);
  const original = useMemo(() => baseline.split("\n"), [baseline]);
  const unchangedTail = useMemo(() => {
    if (original.length === lines.length) return 0;
    let tail = 0;
    while (
      tail < Math.min(original.length, lines.length) &&
      original[original.length - tail - 1] === lines[lines.length - tail - 1]
    )
      tail++;
    return tail;
  }, [original, lines]);

  const deletionBoundary = useMemo(() => {
    if (original.length <= lines.length) return -1;
    let firstDifference = 0;
    while (
      firstDifference < lines.length - unchangedTail &&
      original[firstDifference] === lines[firstDifference]
    )
      firstDifference++;
    return firstDifference === lines.length - unchangedTail
      ? Math.min(firstDifference, lines.length - 1)
      : -1;
  }, [original, lines, unchangedTail]);

  function syncViewport(node: HTMLTextAreaElement) {
    const lineHeight = parseFloat(getComputedStyle(node).lineHeight) || 23;
    const { scrollTop: top, scrollLeft: left, clientHeight } = node;
    const height = clientHeight || 600;
    setViewport((previous) =>
      previous.top === top &&
      previous.left === left &&
      previous.height === height &&
      previous.lineHeight === lineHeight
        ? previous
        : { top, left, height, lineHeight },
    );
  }

  useLayoutEffect(() => {
    const node = input.current!;
    if (hidden) return;
    syncViewport(node);
    const resize =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => syncViewport(node))
        : null;
    resize?.observe(node);
    return () => resize?.disconnect();
  }, [hidden, input]);

  const paint = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = input.current;
    const layer = paint.current;
    if (!node || !layer || hidden || node === document.activeElement) return;
    const hit = layer.querySelector("mark[data-active]");
    if (!hit) return;
    // The paint layer mirrors the textarea. Scroll the actual input, never the overlay.
    const rect = hit.getBoundingClientRect();
    const bounds = layer.getBoundingClientRect();
    const bottom = bounds.top + node.clientHeight;
    const right = node.getBoundingClientRect().left + node.clientWidth;
    if (rect.top < bounds.top) node.scrollTop += rect.top - bounds.top;
    else if (rect.bottom > bottom) node.scrollTop += rect.bottom - bottom;
    if (rect.left < bounds.left) node.scrollLeft += rect.left - bounds.left;
    else if (rect.right > right) node.scrollLeft += rect.right - right;
    syncViewport(node);
  }, [search.active, hidden, input]);

  function indent(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.nativeEvent.isComposing ||
      disabled
    )
      return;
    const node = e.currentTarget;
    const { value, selectionStart: start, selectionEnd: end } = node;
    let insert: string;
    if (e.key === "Tab") {
      insert = "  ";
    } else if (e.key === "Enter") {
      const previousLine = value.slice(
        value.lastIndexOf("\n", start - 1) + 1,
        start,
      );
      const spaces = /^ */.exec(previousLine)?.[0];
      if (!spaces) return;
      insert = "\n" + spaces;
    } else return;
    e.preventDefault();
    // insertText preserves the browser's undo stack for scripted indentation.
    if (!document.execCommand?.("insertText", false, insert)) {
      node.setRangeText(insert, start, end, "end");
      change(node.value);
    }
    syncViewport(node);
  }

  const first = Math.max(0, Math.floor(viewport.top / viewport.lineHeight) - 1);
  const end = Math.min(
    lines.length,
    first + Math.ceil(viewport.height / viewport.lineHeight) + 4,
  );
  return (
    <div className="yaml-editor-field" hidden={hidden}>
      <div className="yaml-editor-gutter" aria-hidden="true">
        <div
          style={{
            transform:
              "translateY(" +
              (first * viewport.lineHeight - viewport.top) +
              "px)",
          }}
        >
          {lines.slice(first, end).map((line, offset) => {
            const index = first + offset;
            const dirty =
              index === deletionBoundary ||
              (line !== original[index] &&
                index < lines.length - unchangedTail);
            const invalid = invalidLine === index + 1;
            return (
              <div
                className={
                  "yaml-editor-line" +
                  (dirty ? " dirty" : "") +
                  (invalid ? " invalid" : "")
                }
                key={index}
              >
                <span>{index + 1}</span>
              </div>
            );
          })}
        </div>
      </div>
      <div ref={paint} className="yaml-editor-paint" aria-hidden="true">
        <div
          style={{
            transform:
              "translate(" + -viewport.left + "px, " + -viewport.top + "px)",
          }}
        >
          <Yaml
            text={draft}
            active={search.active}
            hits={search.hits}
            trailingLine
          />
        </div>
      </div>
      <textarea
        ref={input}
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={invalidLine !== undefined || undefined}
        value={draft}
        onChange={(e) => change(e.currentTarget.value)}
        onScroll={(e) => syncViewport(e.currentTarget)}
        onKeyDown={indent}
        readOnly={disabled}
        wrap="off"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
      />
    </div>
  );
}

export function YamlEditor({
  host,
  object,
  kind,
  cluster,
  unavailable,
  close,
  finish,
  dismissGuard,
}: Props) {
  const [target] = useState(() => ({ host, object, kind, cluster }));
  const [snapshot, setSnapshot] = useState<ResultOf<"yamlDraft">>();
  const [draft, setDraft] = useState("");
  const search = useTextSearch(draft);
  const [preview, setPreview] = useState<Preview>();
  const localOnly =
    preview?.type === "yamlReview" && preview.localOnly === true;
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [draftLocked, setDraftLocked] = useState(false);
  const [applyUncertain, setApplyUncertain] = useState(false);
  const [discard, setDiscard] = useState<{ proceed: () => void }>();
  const dialog = useRef<HTMLDialogElement>(null);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const reviewTitle = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const active = useRef(false);
  const edit = useRef<string>(null);
  const inFlight = useRef<Pending>(null);
  const generation = useRef(0);
  const submittedReview = useRef<string>(null);
  const describedBy = useId();
  const discardTitle = useId();
  const dirty = snapshot !== undefined && draft !== snapshot.baseline;
  const oversized = useMemo(
    () =>
      draft.length > MAX_DRAFT_BYTES ||
      new TextEncoder().encode(draft).length > MAX_DRAFT_BYTES,
    [draft],
  );
  const invalidLocation = error.match(/\bline (\d+)(?:, column (\d+))?/i);
  const invalidLine = invalidLocation ? Number(invalidLocation[1]) : undefined;
  const canReview =
    !pending &&
    !unavailable &&
    !draftLocked &&
    !oversized &&
    dirty &&
    !!draft.trim();

  function cancelEdit() {
    if (!edit.current || inFlight.current === "apply") return;
    const id = edit.current;
    edit.current = null;
    void request(
      target.host,
      { type: "cancelYaml", edit: id },
      "yamlCleared",
    ).catch(() => {});
  }

  useLayoutEffect(() => {
    const node = dialog.current!;
    const lastFocus = document.activeElement;
    active.current = true;
    node.showModal();
    title.current?.focus();
    return () => {
      active.current = false;
      generation.current++;
      cancelEdit();
      node.close();
      if (lastFocus instanceof HTMLElement && lastFocus.isConnected)
        lastFocus.focus();
    };
  }, [target]);

  useEffect(() => {
    let abandoned = false;
    // Defer Begin so an immediately unmounted editor never reserves a session.
    void Promise.resolve().then(async () => {
      if (abandoned) return;
      try {
        const reply = await request(
          target.host,
          { type: "beginYaml", object: target.object },
          "yamlDraft",
        );
        if (abandoned || !active.current) {
          void request(
            target.host,
            { type: "cancelYaml", edit: reply.edit },
            "yamlCleared",
          ).catch(() => {});
          return;
        }
        edit.current = reply.edit;
        setSnapshot(reply);
        setDraft(reply.yaml);
      } catch (error) {
        if (!abandoned && active.current) setError(message(error));
      }
    });
    return () => {
      abandoned = true;
    };
  }, [target]);

  useLayoutEffect(() => {
    if (unavailable) {
      generation.current++;
      setPreview(undefined);
    }
  }, [unavailable]);

  useLayoutEffect(() => {
    if (preview) reviewTitle.current?.focus();
    else if (snapshot) input.current?.focus();
  }, [preview, snapshot]);

  useLayoutEffect(() => {
    if (invalidLine === undefined || !input.current) return;
    const node = input.current;
    const lines = draft.split("\n");
    if (invalidLine < 1 || invalidLine > lines.length) return;
    let start = 0;
    for (let index = 1; index < invalidLine; index++)
      start += lines[index - 1].length + 1;
    const column = Math.max(0, Number(invalidLocation?.[2] ?? "1") - 1);
    const position = start + Math.min(column, lines[invalidLine - 1].length);
    node.focus();
    node.setSelectionRange(position, position);
    const height = parseFloat(getComputedStyle(node).lineHeight) || 23;
    node.scrollTop = Math.max(0, (invalidLine - 2) * height);
  }, [error]);

  useEffect(() => {
    if (preview?.type !== "yamlReview") return;
    const timer = setTimeout(() => {
      if (inFlight.current === "apply") return;
      setPreview(undefined);
      setError("This review expired. Review changes again before applying.");
    }, REVIEW_LIFETIME);
    return () => clearTimeout(timer);
  }, [preview]);

  useLayoutEffect(() => {
    if (!dirty && pending !== "apply") return;
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, pending]);

  useLayoutEffect(() => {
    if (!discard) return;
    const node = discardDialog.current!;
    const lastFocus = document.activeElement;
    node.showModal();
    keepEditing.current?.focus();
    return () => {
      node.close();
      if (
        active.current &&
        lastFocus instanceof HTMLElement &&
        lastFocus.isConnected
      )
        lastFocus.focus();
    };
  }, [discard]);

  function dismiss(proceed: () => void) {
    if (!active.current || inFlight.current === "apply") return;
    if (dirty) {
      if (!discard) setDiscard({ proceed });
    } else {
      proceed();
    }
  }

  useLayoutEffect(() => {
    if (!dismissGuard) return;
    dismissGuard.current = dismiss;
    return () => {
      dismissGuard.current = null;
    };
  });

  function change(yaml: string) {
    setDraft(yaml);
    setError("");
    setNotice("");
  }

  async function run<T>(
    operation: Pending,
    send: () => Promise<T>,
    receive: (result: T) => void,
  ) {
    if (!active.current || inFlight.current || unavailable) return;
    const requestGeneration = generation.current;
    inFlight.current = operation;
    setPending(operation);
    setError("");
    setNotice("");
    try {
      const result = await send();
      if (active.current && generation.current === requestGeneration)
        receive(result);
    } catch (error) {
      const stale = generation.current !== requestGeneration;
      const code = errorCode(error);
      const unknownApply =
        operation === "apply" && (code === "outcomeUnknown" || !code);
      const unknownResolution = operation === "resolve" && !code;
      if (active.current && (!stale || unknownApply)) {
        setPreview(undefined);
        if (unknownApply) {
          setApplyUncertain(true);
          setError(
            stale
              ? "Apply outcome is unknown. Kubernetes may have applied the patch before this resource became unavailable."
              : "Apply outcome is unknown. Review changes again to read the current resource before any further apply.",
          );
        } else if (unknownResolution || code === "editExpired") {
          setDraftLocked(true);
          setError(
            (unknownResolution
              ? "The conflict resolution could not be confirmed. "
              : applyUncertain
                ? "Apply outcome is unknown. This edit is no longer active. "
                : "This edit is no longer active. ") + REOPEN_GUIDANCE,
          );
        } else {
          setError(message(error));
        }
      }
    } finally {
      inFlight.current = null;
      if (active.current) setPending(undefined);
      else cancelEdit();
    }
  }

  function outcome(result: Outcome, rechecked = false) {
    setApplyUncertain(false);
    if (result.type === "yamlResult") {
      edit.current = null;
      finish(result);
    } else {
      setPreview(result);
      if (rechecked && result.type === "yamlReview")
        setNotice("The preview changed. Review it before applying.");
    }
  }

  function review() {
    const id = edit.current;
    if (!id || !canReview) return;
    void run(
      "review",
      () =>
        request(
          target.host,
          { type: "reviewYaml", edit: id, yaml: draft },
          "yamlReview",
          "yamlConflict",
          "yamlResult",
        ),
      outcome,
    );
  }

  function back() {
    const id = edit.current;
    if (!id) return;
    void run(
      "back",
      () =>
        request(target.host, { type: "backToYaml", edit: id }, "yamlCleared"),
      () => setPreview(undefined),
    );
  }

  function accept(index: number) {
    const id = edit.current;
    if (
      !id ||
      preview?.type !== "yamlConflict" ||
      preview.rows[index]?.server !== false
    )
      return;
    const conflictSet = preview.conflictSet;
    void run(
      "resolve",
      () =>
        request(
          target.host,
          {
            type: "acceptYamlCurrent",
            edit: id,
            conflictSet,
            index,
          },
          "yamlDraft",
        ),
      (reply) => {
        edit.current = reply.edit;
        setSnapshot(reply);
        setDraft(reply.yaml);
        setPreview(undefined);
        setNotice(
          reply.yaml === reply.baseline
            ? "Current value retained. No draft changes remain."
            : "Current value retained. Review the remaining changes.",
        );
      },
    );
  }

  function apply(event: MouseEvent<HTMLButtonElement>) {
    // The primary control stays mounted across reviews so browsers count
    // repeated pointer clicks. Keyboard activation has a click detail of zero.
    if (event.detail > 1) return;
    if (preview?.type !== "yamlReview" || !preview.rows.length) return;
    const review = preview.review;
    if (submittedReview.current === review) return;
    void run(
      "apply",
      () => {
        submittedReview.current = review;
        return request(
          target.host,
          {
            type: "applyYaml",
            review,
            ...(localOnly && { confirmLocal: true as const }),
          },
          "yamlResult",
          "yamlReview",
          "yamlConflict",
        );
      },
      (result) => outcome(result, true),
    );
  }

  const status = unavailable
    ? "This resource is unavailable. You can still copy your draft."
    : oversized
      ? "The draft exceeds the 1 MiB editing limit."
      : pending === "review"
        ? "Checking changes with Kubernetes…"
        : pending === "apply"
          ? "Applying changes…"
          : notice ||
            (preview
              ? preview.type === "yamlConflict"
                ? "Resolve conflicts or return to the editor."
                : preview.rows.length +
                  (preview.rows.length === 1
                    ? " field change"
                    : " field changes")
              : snapshot
                ? "Status and generated metadata are preserved. Kubernetes does not store comments."
                : error
                  ? ""
                  : "Loading editable YAML…");

  return (
    <>
      <dialog
        ref={dialog}
        onKeyDown={focusSearch}
        className="yaml-editor-dialog"
        aria-label="Edit YAML"
        onCancel={(event) => {
          event.preventDefault();
          dismiss(close);
        }}
      >
        <header className="yaml-editor-target">
          <div>
            <h1 ref={title} tabIndex={-1}>
              {target.object.name}
            </h1>
            <span>{target.kind.kind}</span>
          </div>
          <div>
            <span className="yaml-editor-location">
              <Server aria-hidden="true" /> Cluster <b>{target.cluster}</b>
            </span>
            <span className="yaml-editor-location">
              {target.object.namespace ? (
                <>
                  Namespace <b>{target.object.namespace}</b>
                </>
              ) : (
                "Cluster-wide"
              )}
            </span>
          </div>
        </header>
        <section className="yaml-editor-panel">
          <div className="yaml-editor-tools">
            <div className="yaml-editor-steps" aria-label="YAML editing steps">
              <span aria-current={preview ? undefined : "step"}>
                <Pencil aria-hidden="true" /> Edit YAML
              </span>
              <span aria-current={preview ? "step" : undefined}>
                <ListPlus aria-hidden="true" /> Review changes
              </span>
            </div>
            {snapshot && (
              <span className={"yaml-editor-state" + (dirty ? " dirty" : "")}>
                {dirty ? "Unsaved changes" : "No changes"}
              </span>
            )}
          </div>
          {snapshot && !preview && <SearchBar search={search} />}
          <div className="yaml-editor-stage">
            {snapshot && (
              <DraftInput
                search={search}
                label={target.kind.kind + " YAML"}
                baseline={snapshot.baseline}
                draft={draft}
                invalidLine={invalidLine}
                disabled={!!pending || draftLocked}
                hidden={!!preview}
                describedBy={describedBy}
                input={input}
                change={change}
              />
            )}
            {preview && (
              <div className="yaml-editor-review">
                <h2 tabIndex={-1} ref={reviewTitle}>
                  Review changes to {target.object.name}
                </h2>
                <p>
                  {target.kind.kind}
                  {target.object.namespace
                    ? " in " + target.object.namespace
                    : " · Cluster-wide"}{" "}
                  on {target.cluster}
                </p>
                {preview.type === "yamlReview" && (
                  <p>
                    Applying these changes sets kubecmdr.io/last-edited-at to
                    the Kubernetes API server time.
                  </p>
                )}
                {localOnly && (
                  <div
                    className="yaml-review-warning"
                    role="alert"
                    key={preview.review}
                  >
                    <strong>Local review only.</strong> kubecmdr could not
                    verify which server handles this API. Applying sends a live
                    change without a server preview. The server may reject or
                    modify it.
                  </div>
                )}
                <fieldset disabled={!!pending || unavailable}>
                  <YamlReview
                    rows={preview.rows}
                    conflict={preview.type === "yamlConflict"}
                    accept={accept}
                  />
                </fieldset>
              </div>
            )}
          </div>
          <footer className="yaml-editor-footer">
            <div className="yaml-editor-messages" id={describedBy}>
              {error && <div role="alert">{error}</div>}
              <div role="status">{status}</div>
            </div>
            <div className="yaml-editor-actions">
              <button
                type="button"
                disabled={!!pending && (!!preview || pending === "apply")}
                onClick={preview ? back : () => dismiss(close)}
              >
                {preview ? "Back to editor" : "Cancel"}
              </button>
              <button
                type="button"
                className="primary"
                onClick={preview ? apply : review}
                disabled={
                  preview
                    ? !!pending ||
                      unavailable ||
                      preview.type !== "yamlReview" ||
                      !preview.rows.length
                    : !canReview
                }
              >
                {localOnly
                  ? "Apply without preview"
                  : preview
                    ? "Apply"
                    : "Review changes"}
              </button>
            </div>
          </footer>
        </section>
        <p className="yaml-editor-hint">
          {snapshot && !preview
            ? "Tab indents two spaces · Shift+Tab leaves the editor"
            : "\u00a0"}
        </p>
      </dialog>
      {discard && (
        <dialog
          className="yaml-editor-discard"
          ref={discardDialog}
          aria-labelledby={discardTitle}
          onCancel={(event) => {
            event.preventDefault();
            setDiscard(undefined);
          }}
        >
          <h2 id={discardTitle}>Discard your changes?</h2>
          <p>The draft will be lost.</p>
          <div className="yaml-editor-actions">
            <button
              ref={keepEditing}
              type="button"
              onClick={() => setDiscard(undefined)}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                setDiscard(undefined);
                discard.proceed();
              }}
            >
              Discard changes
            </button>
          </div>
        </dialog>
      )}
    </>
  );
}
