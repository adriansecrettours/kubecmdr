// The trusted broker supplies the JOSE implementation and the protected
// deployment snapshot. No token, key URL or job ID comes from a PR.
const issuer = "https://token.actions.githubusercontent.com";
const repo = "dadasco/kubecmdr";
const prefix = "repo:dadasco@206176390/kubecmdr@1493706001";
const workflow = repo + "/.github/workflows/cla-external.yml@refs/heads/main";
const numeric = (value) =>
  typeof value === "string" &&
  /^[1-9][0-9]{0,15}$/.test(value) &&
  Number.isSafeInteger(Number(value));
function requirePeer(ok) {
  if (!ok) throw Error("CLA peer unavailable");
}

export function githubPeers(jose, consume) {
  return verifier(jose, consume, false);
}

// Separate entry point. Production callers cannot select a rehearsal
// identity with a client-controlled role, audience or scope.
export function rehearsalPeers(jose, consume) {
  return verifier(jose, consume, true);
}
function verifier(jose, consume, lab) {
  const keys = jose.createRemoteJWKSet(new URL(issuer + "/.well-known/jwks"), {
    timeoutDuration: 3000,
  });
  return async function authenticate(token, scope, role) {
    try {
      const { run, base, reader, merge, expiresAt, intake } = scope;
      const live = intake !== undefined;
      requirePeer(
        !live || (numeric(intake) && intake !== reader && intake !== merge),
      );
      const now = Date.now();
      requirePeer(
        typeof token === "string" &&
          token.length > 0 &&
          token.length <= 16384 &&
          (["reader", "merge"].includes(role) || (live && role === "intake")) &&
          [run, reader, merge].every(numeric) &&
          reader !== merge &&
          typeof base === "string" &&
          /^[0-9a-f]{40}$/.test(base) &&
          !/^0+$/.test(base) &&
          Number.isSafeInteger(expiresAt) &&
          now < expiresAt &&
          expiresAt - now <= 60000,
      );
      const environment = lab ? "cla-rehearsal" : "cla-" + role;
      const subject = prefix + ":environment:" + environment;
      const audience =
        (live && lab
          ? "urn:kubecmdr:cla:trio-lab:v1:"
          : live
            ? "urn:kubecmdr:cla:coordinate:v1:"
            : lab
              ? "urn:kubecmdr:cla:relay-lab:v1:"
              : "urn:kubecmdr:cla:private-link:v1:") +
        run +
        ":" +
        role;
      const { payload: p, protectedHeader: h } = await jose.jwtVerify(
        token,
        keys,
        {
          algorithms: ["RS256"],
          issuer,
          subject,
          audience,
          maxTokenAge: 60,
          requiredClaims: ["iat", "nbf", "exp", "jti"],
        },
      );
      const after = Date.now();
      requirePeer(
        typeof h.kid === "string" &&
          h.kid.length > 0 &&
          h.alg === "RS256" &&
          p.aud === audience &&
          p.environment === environment &&
          p.repository === repo &&
          p.repository_id === "1493706001" &&
          p.repository_owner_id === "206176390" &&
          p.actor_id === "152498" &&
          p.run_id === run &&
          p.run_attempt === "1" &&
          p.check_run_id === scope[role] &&
          p.runner_environment === "github-hosted" &&
          p.event_name === "workflow_dispatch" &&
          p.ref === "refs/heads/main" &&
          p.ref_type === "branch" &&
          p.sha === base &&
          p.workflow_ref ===
            (live && !lab
              ? repo + "/.github/workflows/cla-coordinate.yml@refs/heads/main"
              : lab
                ? repo + "/.github/workflows/cla-relay-test.yml@refs/heads/main"
                : workflow) &&
          p.workflow_sha === base &&
          [p.iat, p.nbf, p.exp].every(Number.isSafeInteger) &&
          p.iat * 1000 <= after &&
          p.exp * 1000 >= expiresAt &&
          typeof p.jti === "string" &&
          p.jti.length > 0 &&
          after >= now &&
          after < expiresAt,
      );
      // Reserve once per job, including across worker restarts. A new token
      // cannot reopen a consumed role. Never retry an uncertain reservation.
      requirePeer((await consume(run, role, expiresAt)) === true);
      const end = Date.now();
      requirePeer(end >= after && end < expiresAt);
      return Object.freeze({ run, role, expiresAt });
    } catch {
      throw Error("CLA peer unavailable");
    }
  };
}

// A trusted host supplies two already confidential connections for one
// independently pinned deployment. Never derive the expected roles or
// scope from request parameters. Neither connection receives the other JWT.
export async function connectPeers(authenticate, expected, reader, merge) {
  const scope = Object.freeze({ ...expected });
  let last = Date.now();
  function current() {
    const time = Date.now();
    requirePeer(
      time >= last && time < scope.expiresAt && scope.expiresAt - time <= 60000,
    );
    last = time;
  }
  try {
    current();
    requirePeer(reader !== merge && typeof reader.request === "function");
    await Promise.all(
      [
        [reader, "reader"],
        [merge, "merge"],
      ].map(async ([peer, role]) => {
        const verified = await authenticate(peer.token, scope, role);
        requirePeer(
          verified.role === role &&
            verified.run === scope.run &&
            verified.expiresAt === scope.expiresAt,
        );
      }),
    );
    current();
  } catch {
    throw Error("CLA peer unavailable");
  }
  let ready = true,
    previous;
  // Bind this callback exclusively to the authenticated merge connection.
  return async function exchange(digest) {
    requirePeer(ready);
    ready = false;
    let timer;
    try {
      current();
      requirePeer(
        typeof digest === "string" &&
          /^[a-f0-9]{64}$/.test(digest) &&
          digest !== previous,
      );
      const response = await Promise.race([
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error()), scope.expiresAt - last);
        }),
        reader.request(digest),
      ]);
      current();
      requirePeer(
        typeof response === "string" &&
          response.length === 151 &&
          response.startsWith(digest + ".") &&
          /^[a-zA-Z0-9_-]{86}$/.test(response.slice(65)),
      );
      ready = previous === undefined;
      previous = digest;
      return response;
    } catch {
      throw Error("CLA peer unavailable");
    } finally {
      clearTimeout(timer);
    }
  };
}
