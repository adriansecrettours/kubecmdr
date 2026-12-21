import { participants } from "./cla-github.mjs";
import { privateId, names } from "./laptop.mjs";
import { sign } from "node:crypto";
import { id, revision } from "./github.mjs";

export function requireEvidence(value) {
  if (!value) throw Error("Unverified review evidence");
}
const repo = "dadasco/kubecmdr";
export function validate(config) {
  requireEvidence(
    config.repoId === 1493706001 &&
      config.organizationId === 206176390 &&
      config.maintainerId === 152498 &&
      config.issuer === 15368 &&
      [config.appId, config.releaseId, config.installationId].every(id) &&
      new Set([config.appId, config.releaseId, config.issuer]).size === 3,
  );
}
export async function request(url, token, method, body, send = fetch) {
  const response = await send(url, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "User-Agent": "kubecmdr-policy",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("Review API failed: " + response.status);
  return response.json();
}
// Resolve the editor separately. REST retains the original author even after edits.
const connectorQuery = `query($number:Int!,$ids:[ID!]!){
 repository(owner:"dadasco",name:"kubecmdr"){
   databaseId
   pullRequest(number:$number){
     headRefOid baseRefOid baseRefName mergedAt
     commits(first:1){totalCount}
     history:timelineItems(first:100,itemTypes:[PULL_REQUEST_COMMIT,ISSUE_COMMENT,COMMENT_DELETED_EVENT]){
       nodes{__typename ... on PullRequestCommit{commit{oid}} ... on IssueComment{id lastEditedAt} ... on CommentDeletedEvent{createdAt}}
       pageInfo{hasNextPage}
     }
     timelineItems(first:1,itemTypes:[BASE_REF_CHANGED_EVENT,HEAD_REF_FORCE_PUSHED_EVENT,HEAD_REF_DELETED_EVENT,HEAD_REF_RESTORED_EVENT]){
       nodes{__typename ... on HeadRefDeletedEvent{createdAt}} pageInfo{hasNextPage}
     }
   }
 }
 nodes(ids:$ids){... on IssueComment{
   id body isMinimized lastEditedAt
   author{__typename ... on Bot{id}}
   editor{__typename ... on Bot{id}}
 }}
}`;

export async function nativeInfo(call, number, ids) {
  const result = await call("/graphql", "POST", {
    query: connectorQuery,
    variables: { number, ids },
  });
  requireEvidence(
    !result.errors && result.data.repository.databaseId === 1493706001,
  );
  return {
    pr: result.data.repository.pullRequest,
    comments: result.data.nodes,
  };
}

export async function installation(config, key, send = fetch) {
  validate(config);
  const encode = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({ iat: now - 60, exp: now + 480, iss: config.appId });
  const jwt =
    unsigned +
    "." +
    sign("RSA-SHA256", Buffer.from(unsigned), key).toString("base64url");
  const root = "https://api.github.com";
  const app = await request(
    root + "/repos/" + repo + "/installation",
    jwt,
    "GET",
    undefined,
    send,
  );
  requireEvidence(
    app.id === config.installationId &&
      app.app_id === config.appId &&
      app.account.id === config.organizationId &&
      app.repository_selection === "selected" &&
      app.suspended_at === null,
  );
  const permissions = {
    contents: "read",
    pull_requests: "read",
    checks: "write",
    actions: "read",
    metadata: "read",
  };
  for (const [name, level] of Object.entries(app.permissions))
    requireEvidence(permissions[name] === level);
  const grant = await request(
    root + "/app/installations/" + app.id + "/access_tokens",
    jwt,
    "POST",
    { repository_ids: [config.repoId], permissions },
    send,
  );
  requireEvidence(
    grant.token &&
      Object.entries(permissions).every(([k, v]) => grant.permissions[k] === v),
  );
  const call = (path, method = "GET", data) =>
    request(root + path, grant.token, method, data, send);
  const access = await call("/installation/repositories");
  requireEvidence(
    access.total_count === 1 &&
      access.repositories[0].id === config.repoId &&
      access.repositories[0].full_name === repo &&
      access.repositories[0].owner.id === config.organizationId,
  );
  const api = (path, ...args) => call("/repos/" + repo + "/" + path, ...args);
  api.integration = async (source, target) => {
    const { liveSource } = await import("./cla-live-source.mjs");
    return liveSource(call, source, target)();
  };
  api.claParticipants = (number) => participants(call, number, Date.now());
  attachReviewReads(api, call, config.repoId);
  // Use a separate single-repository grant. Never send the public checks
  // token to the private runner repository or expose either to a PR.
  let privateReader;
  api.laptop = async (path) => {
    requireEvidence(
      /^actions\/(workflows\/checks\.yml\/runs|runs\/[1-9]\d*\/attempts\/1\/jobs)\?/.test(
        path,
      ),
    );
    privateReader ??= laptopReader(root, app.id, jwt, send);
    return (await privateReader)(path);
  };
  return api;
}

export function attachReviewReads(api, call, repoId) {
  api.nativeInfo = (number, ids) => nativeInfo(call, number, ids);
  api.threads = async (number) => {
    const result = await call("/graphql", "POST", {
      query:
        'query($number:Int!){repository(owner:"dadasco",name:"kubecmdr"){databaseId pullRequest(number:$number){headRefOid baseRefOid reviewThreads(first:100){totalCount nodes{isResolved}}}}}',
      variables: { number },
    });
    requireEvidence(
      !result.errors && result.data.repository.databaseId === repoId,
    );
    return result.data.repository.pullRequest;
  };
  return api;
}

async function laptopReader(root, installationId, jwt, send) {
  const grant = await request(
    root + "/app/installations/" + installationId + "/access_tokens",
    jwt,
    "POST",
    {
      repository_ids: [privateId],
      permissions: { actions: "read", metadata: "read" },
    },
    send,
  );
  requireEvidence(
    grant.token &&
      grant.permissions.actions === "read" &&
      Object.entries(grant.permissions).every(
        ([k, v]) => ["metadata", "actions"].includes(k) && v === "read",
      ),
  );
  const get = (path) =>
    request(root + path, grant.token, "GET", undefined, send);
  const scope = await get("/installation/repositories");
  const target = scope.repositories[0];
  requireEvidence(
    scope.total_count === 1 &&
      scope.repositories.length === 1 &&
      target.id === privateId &&
      target.owner.id === 206176390 &&
      target.private === true &&
      /^dadasco\/[a-zA-Z0-9_-]+$/.test(target.full_name),
  );
  return (path) => get("/repos/" + target.full_name + "/" + path);
}

export async function all(api, path, field) {
  const rows = [];
  for (let n = 1; n <= 100; n++) {
    const data = await api(
      path + (path.includes("?") ? "&" : "?") + "per_page=100&page=" + n,
    );
    const items = field ? data[field] : data;
    requireEvidence(Array.isArray(items));
    rows.push(...items);
    if (items.length < 100) {
      requireEvidence(!field || data.total_count === rows.length);
      return rows;
    }
  }
  throw Error("Incomplete pagination");
}

export function publisher(api, config) {
  return async (check, output) => {
    const rev = revision(check);
    requireEvidence(
      rev.repoId === config.repoId &&
        check.appId === config.appId &&
        (check.name === "kubecmdr-policy" ||
          names.some((n) => check.name === "laptop/" + n)) &&
        ["success", "failure"].includes(check.conclusion),
    );
    const path =
      "commits/" +
      rev.headSha +
      "/check-runs?filter=all&app_id=" +
      config.appId;
    const existing = async () =>
      (await all(api, path, "check_runs")).filter(
        (x) => x.name === check.name && x.app.id === config.appId,
      );
    const rows = await existing();
    requireEvidence(rows.length <= 1);
    const payload = {
      name: check.name,
      status: "completed",
      conclusion: check.conclusion,
      external_id: JSON.stringify(rev),
    };
    const notice =
      output &&
      check.name === "kubecmdr-policy" &&
      check.conclusion === "failure" &&
      rev.repoId !== rev.sourceRepoId;
    const sameNotice = (row) =>
      row.output?.title === output.title &&
      row.output?.summary === output.summary;
    // Preserve the invitation time across identical policy sweeps. A new
    // invitation after a pause must not inherit the previous completion time.
    if (
      rows.length === 1 &&
      (check.name.startsWith("laptop/") || (notice && sameNotice(rows[0]))) &&
      rows[0].head_sha === rev.headSha &&
      Object.entries(payload).every(([k, v]) => rows[0][k] === v)
    )
      return check;
    const body = notice
      ? {
          ...payload,
          output,
          completed_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        }
      : payload;
    const item = rows.length
      ? await api("check-runs/" + rows[0].id, "PATCH", body)
      : await api("check-runs", "POST", { ...body, head_sha: rev.headSha });
    requireEvidence(id(item.id) && (!rows.length || item.id === rows[0].id));
    const verified = await existing();
    const x = verified[0];
    requireEvidence(
      verified.length === 1 &&
        x.id === item.id &&
        (!notice || sameNotice(x)) &&
        x.head_sha === rev.headSha &&
        Object.entries(payload).every(([k, v]) => x[k] === v),
    );
    return check;
  };
}
