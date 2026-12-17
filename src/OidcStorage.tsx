import { useEffect, useId, useMemo, useState } from "react";
import type { Host, ResultOf } from "./host";
import { message, request } from "./transport";

type Props = { host: Host; source: string; context: string };
type FileProps = Pick<Props, "host" | "source"> & { contexts: { name: string }[] };
type Info = ResultOf<"oidcInfo">;

export function oidcInfo(host: Host, source: string, context: string): Promise<Info> {
  return request(host, { type: "oidcInfo", source, context }, "oidcInfo");
}

export function OidcStorage({ host, source, context }: Props) {
  const contexts = useMemo(() => [{ name: context }], [context]);
  return <FileStorage host={host} source={source} contexts={contexts} />;
}

export function FileStorage({ host, source, contexts }: FileProps) {
  // Remount on selection changes so late reads and saves cannot affect another file or context.
  return (
    <Storage
      key={JSON.stringify([source, contexts])}
      host={host}
      source={source}
      contexts={contexts}
    />
  );
}

function Storage({ host, source, contexts }: FileProps) {
  const [selected, setSelected] = useState<{ context: string; info: Info }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const hint = useId();
  useEffect(() => {
    let stale = false;
    async function scan() {
      let failed = false;
      setError("");
      for (const { name: context } of contexts) {
        // Unsupported contexts (e.g. exec) can coexist with OIDC in the same file.
        const info = await oidcInfo(host, source, context).catch((e: unknown) => {
          if (!(e && typeof e === "object" && "code" in e && e.code === "unsupported_auth"))
            failed = true;
        });
        if (stale) return;
        if (info && info.state !== "none") {
          setSelected({ context, info });
          return;
        }
      }
      setSelected(undefined);
      if (failed)
        setError(
          "Could not check OIDC token sharing. Check secure storage and file access, then reopen this panel.",
        );
    }
    void scan();
    return () => {
      stale = true;
    };
  }, [host, source, contexts]);

  async function save(share: boolean) {
    if (!selected || saving) return;
    const { context, info } = selected;
    setSaving(true);
    setError("");
    try {
      await request(host, { type: "oidcSet", source, share, expected: info.revision }, "oidcDone");
    } catch (e) {
      setError(message(e));
    }
    // Always read the current revision, including after a conflict or lost response.
    try {
      const current = await oidcInfo(host, source, context);
      setSelected(current.state === "none" ? undefined : { context, info: current });
    } catch (e) {
      setSelected(undefined);
      setError(message(e));
    } finally {
      setSaving(false);
    }
  }

  const info = selected?.info;
  if (!info && !error) return null;
  return (
    <div className="oidc-storage">
      {info &&
        (info.eligible || info.share ? (
          <>
            <label>
              <input
                type="checkbox"
                aria-describedby={hint}
                checked={info.share}
                disabled={saving}
                onChange={(e) => void save(e.currentTarget.checked)}
              />
              Save refreshed OIDC tokens to kubeconfig
            </label>
            <div id={hint}>
              {!info.eligible && (
                <small>Sharing is unavailable. {info.reason} Uncheck to use private storage.</small>
              )}
              <small>
                Applies to all OIDC users in this file. Other tools can reuse the tokens.
              </small>
              <small>
                When off, new tokens stay private. Rotation may require kubectl sign-in.
              </small>
            </div>
          </>
        ) : (
          <>
            <strong>OIDC storage · Private</strong>
            <small>{info.reason}</small>
          </>
        ))}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
