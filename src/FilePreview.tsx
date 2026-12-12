import { useMemo, useState } from "react";
import type { FileResult } from "./host";
import { Yaml } from "./Yaml";

const pageSize = 500;

// Keep offsets only, even when every byte of the preview is a newline.
function pageOffsets(text: string) {
  const starts = [0];
  let lines = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n" && ++lines % pageSize === 0 && i + 1 < text.length) starts.push(i + 1);
  }
  return starts;
}

export function FilePreview({
  path,
  result,
}: {
  path: string;
  result: Extract<FileResult, { type: "text" | "binary" }>;
}) {
  const [page, setPage] = useState(0);
  const text = result.type === "text" ? result.text : "";
  const starts = useMemo(() => pageOffsets(text), [text]);
  if (result.type === "binary")
    return <p>Binary file or unsupported text encoding. Preview unavailable.</p>;
  if (!text && !result.truncated) return <p>Empty file.</p>;
  const content = text.slice(starts[page], starts[page + 1]);
  const count = content.split("\n").length - Number(content.endsWith("\n"));
  const numbers = Array.from({ length: count }, (_, i) => page * pageSize + i + 1);
  return (
    <>
      {result.truncated && <strong>Preview truncated at 1 MiB.</strong>}
      {starts.length > 1 && (
        <div className="line">
          <button disabled={!page} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span role="status">
            Page {page + 1} of {starts.length}
          </span>
          <button disabled={page === starts.length - 1} onClick={() => setPage(page + 1)}>
            Next
          </button>
        </div>
      )}
      <div key={page} className="files-content" tabIndex={0}>
        <pre aria-hidden>{numbers.join("\n")}</pre>
        {/\.ya?ml$/i.test(path) ? <Yaml text={content} /> : <pre>{content}</pre>}
      </div>
    </>
  );
}
