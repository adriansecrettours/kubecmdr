import { SearchBar, useTextSearch } from "./TextSearch";
import { useRef, useState, useLayoutEffect } from "react";
import { Copy, Pencil } from "lucide-react";
import type { DetailsProps } from "./Details";
import type { ObjectRef } from "./host";
import { Yaml } from "./Yaml";
export function ResourceYaml({
  object,
  details,
  editButton,
  editYaml,
  focusOnOpen,
}: Pick<DetailsProps, "editButton" | "editYaml" | "focusOnOpen"> & {
  object: ObjectRef;
  details?: { yaml: string };
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const yaml = useRef<HTMLDivElement>(null);
  const search = useTextSearch(details?.yaml ?? "");
  useLayoutEffect(() => {
    yaml.current
      ?.querySelector("mark[data-active]")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [search.active]);
  async function copyYaml(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("YAML copied");
    } catch {
      const code = yaml.current?.querySelector("pre");
      const selection = document.getSelection();
      if (!code || !selection) return;
      const range = document.createRange();
      range.selectNodeContents(code);
      selection.removeAllRanges();
      selection.addRange(range);
      setCopyStatus("YAML selected. Use your keyboard to copy it.");
    }
  }
  return (
    <>
      <div className="line">
        {editYaml && (
          <button
            type="button"
            className="action"
            aria-label="Edit YAML"
            title="Edit YAML"
            ref={editButton}
            onClick={() => editYaml(object)}
          >
            <Pencil aria-hidden="true" />
            <span>Edit YAML</span>
          </button>
        )}
        {details && (
          <button
            type="button"
            className="action"
            aria-label="Copy YAML"
            title="Copy YAML"
            onClick={() => void copyYaml(details.yaml)}
          >
            <Copy aria-hidden="true" />
            <span>Copy YAML</span>
          </button>
        )}
        {copyStatus && <span role="status">{copyStatus}</span>}
      </div>
      {focusOnOpen ? (
        <p>YAML is a snapshot from when you opened this panel.</p>
      ) : (
        !editYaml && <p>YAML editing is unavailable in this session.</p>
      )}
      {details ? (
        <div ref={yaml}>
          <SearchBar search={search} />
          <Yaml text={details.yaml} hits={search.hits} active={search.active} />
        </div>
      ) : (
        "Loading…"
      )}
    </>
  );
}
