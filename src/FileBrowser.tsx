import { formatTimestamp } from "./timestamp";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  Link2,
  RefreshCw,
  SquareDashed,
  Calculator,
} from "lucide-react";
import type { FileEntry } from "./host";
import { child, lineage, useFileBrowser, type FileSource } from "./usePodFiles";
import { FilePreview } from "./FilePreview";
import "./PodFiles.css";

type Browser = ReturnType<typeof useFileBrowser>;
function size(bytes: number) {
  const unit = bytes >= 1024 ? Math.min(4, Math.floor(Math.log2(bytes) / 10)) : 0;
  return Number((bytes / 1024 ** unit).toFixed(1)) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][unit];
}
function modified(item: FileEntry) {
  const date = new Date(item.modified * 1000);
  return Number.isNaN(date.getTime()) ? "—" : <time dateTime={date.toISOString()}>{formatTimestamp(date.getTime())}</time>;
}
function visible(entries: FileEntry[], hidden: boolean) {
  return entries
    .filter((item) => hidden || !item.name.startsWith("."))
    .sort(
      (a, b) =>
        Number(b.kind === "directory") - Number(a.kind === "directory") ||
        a.name.localeCompare(b.name),
    );
}
function Icon({ kind, open }: { kind: FileEntry["kind"]; open?: boolean }) {
  const Glyph = {
    directory: open ? FolderOpen : Folder,
    regular: File,
    link: Link2,
    special: SquareDashed,
  }[kind];
  return <Glyph aria-hidden className={kind === "directory" ? "files-folder" : undefined} />;
}
const messages = new Map([
  ["filesDisabled", "Files is disabled for this connection."],
  ["filesBusy", "Two file operations are running. Wait for one to finish."],
  ["filesStopped", "The container is not running."],
  ["filesChanged", "The container restarted or changed. Refresh the folder."],
  ["filesUnsupportedOS", "Files requires a Linux container."],
  ["filesExecDenied", "Kubernetes denied access to pods/exec."],
  ["filesTransport", "Couldn’t open the Kubernetes exec stream."],
  ["filesTimeout", "The file operation timed out."],
  ["filesCancelled", "The file operation was cancelled."],
  ["filesPathDenied", "Permission denied for this path in the container."],
  ["filesNotFound", "Entry not found. It may have been removed."],
  ["filesPartial", "The partial listing did not include this entry."],
  ["filesNoShell", "Shell unavailable. The container needs sh for this fallback."],
  ["filesNoTools", "Required file tools are missing or incompatible."],
  ["filesType", "Only directories and regular files are supported. Links are not followed."],
  ["filesFailed", "The container couldn’t complete the file operation."],
  ["filesInvalidOutput", "The container returned invalid file data."],
  ["filesInvalidPath", "Invalid container path."],
  ["notFound", "The selected Pod is no longer available."],
  ["tls", "Couldn’t verify the cluster’s TLS connection."],
]);
function filesMessage(code: string): string {
  return messages.get(code) ?? "Couldn’t complete the file operation.";
}
function Failure({ browser, target }: { browser: Browser; target: string }) {
  const op = browser.operations.get(target);
  const code =
    op?.error && typeof op.error === "object" && "code" in op.error ? op.error.code : undefined;
  return (
    <div role="alert" className="line">
      {op?.action === "usage" && "Couldn’t calculate total size. "}
      {filesMessage(typeof code === "string" ? code : "")}
      <button onClick={() => browser.retry(target)}>Retry</button>
    </div>
  );
}
function Branch({
  browser,
  hidden,
  target,
  item,
}: {
  browser: Browser;
  hidden: boolean;
  target: string;
  item?: FileEntry;
}) {
  const folder = !item || item.kind === "directory";
  const open = folder && browser.expanded.has(target);
  const name = item?.name ?? (target === "/" ? "/" : target.split("/").at(-1)!);
  const listing = browser.listings.get(target);
  const selected = browser.path === target;
  const op = browser.operations.get(target);
  const route = open && !listing ? lineage(browser.path) : [];
  const index = route.indexOf(target);
  const next = index >= 0 ? route[index + 1] : undefined;
  const selectedRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (selected)
      selectedRow.current?.scrollIntoView?.({
        block: "nearest",
        inline: "nearest",
      });
  }, [selected]);
  return (
    <>
      <div ref={selectedRow} className="files-node" data-current={selected}>
        {folder ? (
          <button
            className="plain"
            aria-label={(open ? "Collapse " : "Expand ") + name}
            aria-expanded={open}
            onClick={() => browser.toggle(target)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
          </button>
        ) : (
          <span />
        )}
        <button
          className="plain"
          aria-current={selected ? "true" : undefined}
          title={target}
          onClick={() => browser.select(target, item)}
        >
          <Icon kind={item?.kind ?? "directory"} open={open} />
          <bdi>{name}</bdi>
        </button>
      </div>
      {open && (
        <div className="files-children">
          {listing ? (
            visible(listing.entries, hidden).map((entry) => (
              <Branch
                key={entry.name}
                browser={browser}
                hidden={hidden}
                target={child(target, entry.name)}
                item={entry}
              />
            ))
          ) : next ? (
            <Branch
              browser={browser}
              hidden={hidden}
              target={next}
              item={next === browser.path ? browser.entry : undefined}
            />
          ) : null}
          {!selected && op?.loading && <small>Loading…</small>}
          {!selected && !!op?.error && <Failure browser={browser} target={target} />}
          {listing?.partial && <small>Partial listing</small>}
        </div>
      )}
    </>
  );
}
function Summary({ browser, hidden }: { browser: Browser; hidden: boolean }) {
  const { path, listings, entry, result, error, loading } = browser;
  const listing = listings.get(path);
  if (!listing) {
    if (error) return <Failure browser={browser} target={path} />;
    if (loading) return <p role="status">Loading…</p>;
    if (!entry) return <button onClick={() => browser.retry()}>Load folder</button>;
    return (
      <section className="files-preview" aria-label="File preview">
        <bdi>{path}</bdi>
        <small>
          {entry.kind} · {size(entry.bytes)} · {modified(entry)}
        </small>
        {(result?.type === "text" || result?.type === "binary") && (
          <FilePreview path={path} result={result} />
        )}
      </section>
    );
  }
  const rows = visible(listing.entries, hidden);
  const folders = rows.filter((i) => i.kind === "directory").length;
  const files = rows.filter((i) => i.kind === "regular");
  const bytes = files.reduce((sum, i) => sum + i.bytes, 0);
  const others = rows.length - folders - files.length;
  return (
    <>
      <div className="line files-summary">
        {listing.partial && <strong>Partial listing</strong>}
        <span>
          {folders} folder{folders === 1 ? "" : "s"} · {files.length} file
          {files.length === 1 ? "" : "s"} · {size(bytes)} in files
          {others ? " · " + others + " other" : ""}
        </span>
        {!browser.calculate ? null : loading ? (
          <>
            <small>Calculating…</small>
            <button onClick={() => browser.cancel()}>Cancel</button>
          </>
        ) : error ? (
          <Failure browser={browser} target={path} />
        ) : result?.type === "usage" ? (
          <span role="status">
            <strong>{result.kib} KiB</strong> recursive disk usage including hidden entries and
            nested mounts
          </span>
        ) : (
          <button
            onClick={browser.calculate}
            title="Recursive disk usage including hidden entries and nested mounts, without following symlinks"
          >
            <Calculator />
            Calculate total size
          </button>
        )}
      </div>
      {!rows.length ? (
        <p>
          {listing.entries.length
            ? "Only hidden entries."
            : listing.partial
              ? "No entries returned."
              : "Empty folder."}
        </p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Size</th>
              <th>Modified</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.name} onClick={() => browser.select(child(path, item.name), item)}>
                <td>
                  <button className="plain">
                    <Icon kind={item.kind} />
                    <bdi>{item.name}</bdi>
                  </button>
                </td>
                <td>
                  {item.kind === "directory"
                    ? "—"
                    : item.kind === "regular"
                      ? size(item.bytes)
                      : item.kind}
                </td>
                <td>{modified(item)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
export function FileBrowser({ source, children }: { source: FileSource; children?: ReactNode }) {
  const browser = useFileBrowser(source);
  const [hidden, setHidden] = useState(false);
  const route = lineage(browser.path);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [browser.path]);
  return (
    <div className="pod-files">
      <div className="line files-tools">
        {children}
        <div className="files-path" role="navigation" aria-label="Path">
          {route.map((target, i) => (
            <span key={target}>
              {i > 0 && <ChevronRight />}
              <button
                ref={target === browser.path ? current : null}
                className="plain"
                title={target}
                aria-current={target === browser.path ? "page" : undefined}
                onClick={() =>
                  browser.select(target, target === browser.path ? browser.entry : undefined)
                }
              >
                {i === 0 ? "/" : target.split("/").at(-1)}
              </button>
            </span>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={hidden}
            onChange={(e) => {
              setHidden(e.target.checked);
              const index = route.findIndex((p) => p.split("/").at(-1)?.startsWith("."));
              if (index > 0 && !e.target.checked) browser.select(route[index - 1]);
            }}
          />
          Show hidden
        </label>
        <button onClick={browser.refresh}>
          <RefreshCw />
          Refresh
        </button>
      </div>
      <div className="files-split">
        <div role="group" aria-label="File tree" className="files-tree">
          <Branch target="/" browser={browser} hidden={hidden} />
        </div>
        <div className="files-pane" key={browser.path}>
          <Summary browser={browser} hidden={hidden} />
        </div>
      </div>
    </div>
  );
}
