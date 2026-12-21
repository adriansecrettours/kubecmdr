import { createPublicKey, verify } from "node:crypto";

const issuer = "https://token.actions.githubusercontent.com";
const repo = "dadasco/kubecmdr";
const api = "https://api.github.com/repos/" + repo;
function requireMatch(value) {
  if (!value) throw Error("CLA identity diagnostic unavailable");
}
async function request(url, token) {
  const response = await fetch(url, {
    headers: token ? { Authorization: "Bearer " + token } : {},
    signal: AbortSignal.timeout(6000),
    redirect: "error",
  });
  requireMatch(response.ok);
  return response.json();
}

// A diagnostic on the issuing runner only. It never authenticates a remote
// peer, opens a reservation or returns a token or claims to another job.
export async function probe(env, role, get = request, report = () => {}) {
  let phase = "protected context";
  try {
    const {
      GITHUB_RUN_ID: run,
      GITHUB_SHA: base,
      GH_TOKEN: github,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: bearer,
    } = env;
    requireMatch(
      ["reader", "merge"].includes(role) &&
        env.GITHUB_JOB === role &&
        env.GITHUB_RUN_ATTEMPT === "1" &&
        env.GITHUB_REPOSITORY === repo &&
        env.GITHUB_REF === "refs/heads/main" &&
        env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
        env.GITHUB_ACTOR_ID === "152498" &&
        /^[1-9]\d{0,15}$/.test(run) &&
        /^[0-9a-f]{40}$/.test(base) &&
        github &&
        bearer,
    );
    const current = async () =>
      requireMatch((await get(api + "/commits/main", github)).sha === base);
    await current();
    phase = "job identity";
    const { jobs, total_count } = await get(
      api + "/actions/runs/" + run + "/attempts/1/jobs",
      github,
    );
    requireMatch(
      total_count === 2 &&
        jobs.length === 2 &&
        new Set(jobs.map((j) => j.id)).size === 2,
    );
    for (const name of ["reader", "merge"]) {
      const j = jobs.find((job) => job.name === name);
      requireMatch(
        j &&
          Number.isSafeInteger(j.id) &&
          j.id > 0 &&
          String(j.run_id) === run &&
          j.head_sha === base &&
          j.check_run_url === api + "/check-runs/" + j.id,
      );
    }
    const job = jobs.find((j) => j.name === role);
    requireMatch(job.status === "in_progress");
    phase = "token endpoint";
    const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
    requireMatch(
      url.protocol === "https:" &&
        url.hostname.endsWith(".actions.githubusercontent.com") &&
        !url.username &&
        !url.password &&
        !url.port,
    );
    const audience = "urn:kubecmdr:cla:diagnostic:v1:" + run + ":" + role;
    url.searchParams.set("audience", audience);
    phase = "token issuance";
    const { value } = await get(url, bearer);
    requireMatch(
      typeof value === "string" &&
        value.length <= 16384 &&
        /^[\w-]+\.[\w-]+\.[\w-]+$/.test(value),
    );
    phase = "signature";
    const [header, data, sig] = value.split(".");
    const decode = (part) =>
      JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const h = decode(header);
    requireMatch(
      h.alg === "RS256" &&
        typeof h.kid === "string" &&
        h.kid &&
        !Object.hasOwn(h, "crit") &&
        !Object.hasOwn(h, "b64"),
    );
    const { keys } = await get(issuer + "/.well-known/jwks");
    const matches = keys.filter((k) => k.kid === h.kid);
    requireMatch(
      matches.length === 1 &&
        matches[0].kty === "RSA" &&
        matches[0].use === "sig" &&
        (!matches[0].alg || matches[0].alg === "RS256"),
    );
    const key = createPublicKey({ key: matches[0], format: "jwk" });
    requireMatch(
      verify(
        "RSA-SHA256",
        Buffer.from(header + "." + data),
        key,
        Buffer.from(sig, "base64url"),
      ),
    );
    phase = "signed claims";
    const p = decode(data);
    const environment = "cla-" + role;
    const expected = {
      iss: issuer,
      aud: audience,
      sub:
        "repo:dadasco@206176390/kubecmdr@1493706001:environment:" + environment,
      environment,
      repository: repo,
      repository_id: "1493706001",
      repository_owner_id: "206176390",
      actor_id: "152498",
      run_id: run,
      run_attempt: "1",
      check_run_id: String(job.id),
      runner_environment: "github-hosted",
      event_name: "workflow_dispatch",
      ref: "refs/heads/main",
      ref_type: "branch",
      sha: base,
      workflow_ref:
        repo + "/.github/workflows/cla-external.yml@refs/heads/main",
      workflow_sha: base,
    };
    for (const [name, val] of Object.entries(expected)) {
      phase = "signed claim " + name;
      requireMatch(p[name] === val);
    }
    phase = "validity period";
    const now = Math.floor(Date.now() / 1000);
    requireMatch(
      [p.iat, p.nbf, p.exp].every(Number.isSafeInteger) &&
        p.iat <= now &&
        now - p.iat <= 60 &&
        p.nbf <= now &&
        p.exp > now + 60 &&
        typeof p.jti === "string" &&
        p.jti.length > 0,
    );
    phase = "final main check";
    await current();
  } catch {
    report(phase);
    throw Error("CLA identity diagnostic unavailable");
  }
}
if (import.meta.main) {
  try {
    await probe(process.env, process.argv[2], request, (phase) =>
      console.error("Stopped at " + phase + "."),
    );
    console.log("Signed GitHub identity matched the protected job.");
  } catch {
    console.error("CLA identity diagnostic unavailable.");
    process.exitCode = 1;
  }
}
