import { useEffect, useState } from "react";
import { ChevronDown, ShieldAlert } from "lucide-react";
import type { Host, ObjectRef, ResultOf } from "./host";
import { request } from "./transport";
import { FileBrowser } from "./FileBrowser";

type Props = { host: Host; object: ObjectRef; names: string[] };
export function PodFiles(props: Props) {
  const { view, uid } = props.object;
  return <Access key={JSON.stringify([view.connection, uid, view.generation])} {...props} />;
}
function Access({ host, object, names }: Props) {
  const [access, setAccess] = useState<ResultOf<"fileAccess">>();
  const [failed, setFailed] = useState(false);
  const [container, setContainer] = useState(names[0]);
  const connection = object.view.connection;
  async function check(enable = false) {
    setAccess(undefined);
    setFailed(false);
    try {
      setAccess(await request(host, { type: "fileAccess", connection, enable }, "fileAccess"));
    } catch {
      setFailed(true);
    }
  }
  useEffect(() => {
    void check();
  }, [host, connection]);
  if (failed)
    return (
      <p role="alert">
        Couldn’t check Files access. <button onClick={() => void check()}>Retry</button>
      </p>
    );
  if (!access) return <p>Checking Files access…</p>;
  if (!access.allowed) return <p>Files is disabled by the server operator.</p>;
  if (!access.enabled)
    return (
      <div className="files-consent">
        <strong className="line">
          <ShieldAlert />
          Browse container files
        </strong>
        <p>
          Enabling Files allows Kubernetes exec in all accessible Pods and containers on this
          connection until disconnect. Even read operations can execute untrusted image code and
          reveal mounted Secrets and service account tokens.
        </p>
        <button className="primary" onClick={() => void check(true)}>
          Enable Files
        </button>
      </div>
    );
  if (!container) return <p>No containers found.</p>;
  return (
    <FileBrowser key={container} source={{ kind: "pod", host, object, container }}>
      <ContainerSelect {...{ names, container, setContainer }} />
    </FileBrowser>
  );
}
export function ContainerSelect({
  names,
  container,
  setContainer,
}: {
  names: string[];
  container: string;
  setContainer: (name: string) => void;
}) {
  return (
    <label className="container-select">
      <select
        aria-label="Container"
        title={container}
        value={container}
        onChange={(e) => setContainer(e.target.value)}
      >
        {names.map((n) => (
          <option key={n}>{n}</option>
        ))}
      </select>
      <ChevronDown />
    </label>
  );
}
