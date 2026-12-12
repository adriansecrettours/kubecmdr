import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Server } from "lucide-react";
import type { Account, Cluster, Endpoint, Host, ResultOf, Selection } from "./host";
import { message, request } from "./transport";

export function GoogleClusters({
  host,
  account,
  back,
  connect,
}: {
  host: Host;
  account: Account;
  back: () => void;
  connect: (s: Selection) => void;
}) {
  const [projects, setProjects] = useState<ResultOf<"projects">["projects"]>([]);
  const [error, setError] = useState("");
  const [project, setProject] = useState("");
  const [page, setPage] = useState<ResultOf<"clusters">["page"]>();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Cluster>();
  const [location, setLocation] = useState("");
  const [cluster, setCluster] = useState("");
  const [endpoint, setEndpoint] = useState<Endpoint>("dns");
  useEffect(() => {
    let current = true;
    request(host, { type: "projects", account: account.id }, "projects").then(
      (r) => setProjects(r.projects),
      (e) => {
        if (current) setError(message(e));
      },
    );
    return () => {
      current = false;
    };
  }, [host, account]);
  async function discover() {
    setBusy(true);
    setError("");
    setPage(undefined);
    select();
    try {
      setPage(
        (
          await request(
            host,
            { type: "clusters", project: project.trim(), account: account.id },
            "clusters",
          )
        ).page,
      );
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function select(c?: Cluster) {
    setSelected(c);
    setLocation(c?.location ?? "");
    setCluster(c?.name ?? "");
    setEndpoint(!c || c.endpoints.includes("dns") ? "dns" : "ip");
  }
  const endpoints = selected?.endpoints ?? ["dns", "ip"];
  return (
    <>
      <button className="back plain" onClick={back}>
        <ArrowLeft />
        Connections
      </button>
      <h1>Google Kubernetes Engine</h1>
      <p>{account.label}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void discover();
        }}
      >
        <label htmlFor="project">Project ID</label>
        <div className="line">
          <input
            id="project"
            disabled={busy}
            value={project}
            placeholder="Choose or enter a project ID"
            list="projects"
            onChange={(e) => {
              setProject(e.target.value);
              setPage(undefined);
              select();
            }}
          />
          <datalist id="projects">
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </datalist>
          <button disabled={busy || !project.trim()}>{busy ? "Searching…" : "Find clusters"}</button>
        </div>
      </form>
      {error && <p role="alert">{error} You can enter the project and cluster details manually.</p>}
      {page && (
        <>
          {page.unreachable.length > 0 && (
            <p role="alert">
              Partial results. Unreachable locations include {page.unreachable.join(", ")}.
            </p>
          )}
          {!page.clusters.length ? (
            <p>No clusters found.</p>
          ) : (
            <section className="group">
              {page.clusters.map((c) => (
                <button
                  key={c.location + "/" + c.name}
                  className="choice"
                  aria-pressed={selected === c}
                  onClick={() => select(c)}
                >
                  <Server />
                  <span>
                    {c.name}
                    <small>
                      {c.location} · {c.status}
                    </small>
                  </span>
                  <ArrowRight />
                </button>
              ))}
            </section>
          )}
        </>
      )}
      <h2>{selected ? "Cluster details" : "Enter cluster details"}</h2>
      <form
        className="group manual"
        onSubmit={(e) => {
          e.preventDefault();
          connect({
            type: "google",
            account: account.id,
            project: project.trim(),
            location: location.trim(),
            cluster: cluster.trim(),
            endpoint,
          });
        }}
      >
        <label>
          Location
          <input
            value={location}
            onChange={(e) => {
              setSelected(undefined);
              setLocation(e.target.value);
            }}
          />
        </label>
        <label>
          Cluster name
          <input
            value={cluster}
            onChange={(e) => {
              setSelected(undefined);
              setCluster(e.target.value);
            }}
          />
        </label>
        <label>
          Endpoint
          <select value={endpoint} onChange={(e) => setEndpoint(e.target.value as Endpoint)}>
            {endpoints.map((ep) => (
              <option key={ep} value={ep}>
                {ep.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        {!endpoints.length && <p>No supported endpoint is enabled.</p>}
        <button
          className="primary"
          disabled={busy || !endpoints.length || !cluster.trim() || !location.trim() || !project.trim()}
        >
          Connect
          <ArrowRight />
        </button>
      </form>
    </>
  );
}
