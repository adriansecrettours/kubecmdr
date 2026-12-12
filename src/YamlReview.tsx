import type { FieldDiff } from "./host";

function fieldLabel(pointer: string) {
  if (!pointer) return "Resource";
  return pointer
    .slice(1)
    .split("/")
    .reduce((label, token) => {
      const field = token.replace(/~1/g, "/").replace(/~0/g, "~");
      if (/^[A-Za-z_$][\w$-]*$/.test(field))
        return label ? label + "." + field : field;
      return (
        label +
        "[" +
        (/^(?:0|[1-9]\d*)$/.test(field) ? field : JSON.stringify(field)) +
        "]"
      );
    }, "");
}

function DiffValue({
  sign,
  label,
  value,
  tone,
}: {
  sign: string;
  label: string;
  value: string | null;
  tone: "before" | "after" | "current";
}) {
  return (
    <div className={"yaml-diff-value " + tone}>
      <div className="yaml-diff-sign" aria-hidden="true">
        {sign}
      </div>
      <div>
        <div className="yaml-diff-label">{label}</div>
        <pre>{value ?? <em>Absent</em>}</pre>
      </div>
    </div>
  );
}

export function YamlReview({
  rows,
  conflict,
  accept,
}: {
  rows: FieldDiff[];
  conflict: boolean;
  accept: (index: number) => void;
}) {
  function renderRow(row: FieldDiff, index: number) {
    return (
      <section className="yaml-diff" key={index}>
        <h3>{fieldLabel(row.path)}</h3>
        <DiffValue
          sign="−"
          label={conflict ? "Original" : "Before"}
          value={row.before}
          tone="before"
        />
        {conflict && (
          <DiffValue
            sign="·"
            label={row.server ? "Kubernetes preview" : "Current"}
            value={row.current}
            tone="current"
          />
        )}
        <DiffValue
          sign="+"
          label={conflict ? "Draft" : "After"}
          value={row.after}
          tone="after"
        />
        {conflict && !row.server && (
          <div className="yaml-diff-actions">
            <button type="button" onClick={() => accept(index)}>
              Use current value
            </button>
          </div>
        )}
      </section>
    );
  }
  return (
    <>
      {conflict && (
        <div className="yaml-review-warning" role="status">
          <strong>These edits need attention</strong>
          <p>
            {rows.some((row) => !row.server) &&
              "Use the current value for a conflicting field to retain live changes, or revise your draft."}
            {rows.some((row) => row.server) &&
              " Kubernetes returned different values for some requested edits. Revise those edits to continue."}
          </p>
        </div>
      )}
      {rows.map((row, index) => !row.server && renderRow(row, index))}
      {rows.some((row) => row.server) && (
        <section className="yaml-review-server">
          <h3>
            {conflict
              ? "Edits changed by Kubernetes"
              : "Additional server changes"}
          </h3>
          {rows.map((row, index) => row.server && renderRow(row, index))}
        </section>
      )}
    </>
  );
}
