import { changes } from "./evidence.mjs";
import { revision } from "./github.mjs";
import { installation, requireEvidence as verify } from "./installation.mjs";
import { readFileSync } from "node:fs";

const repository = "dadasco/kubecmdr";
export function templates() {
  const common = { public: false, url: "https://github.com/" + repository };
  return {
    policy: {
      ...common,
      name: "kubecmdr-review",
      default_permissions: {
        metadata: "read",
        contents: "read",
        pull_requests: "read",
        checks: "write",
        actions: "read",
      },
      default_events: [
        "pull_request",
        "pull_request_review",
        "pull_request_review_thread",
        "push",
        "workflow_run",
        "check_run",
        "check_suite",
      ],
    },
    release: {
      ...common,
      name: "kubecmdr-release",
      default_permissions: {
        metadata: "read",
        contents: "write",
        checks: "read",
        pull_requests: "read",
      },
      default_events: [],
    },
    config: {
      activation: false,
      providerEnabled: false,
      repoId: 1493706001,
      organizationId: 206176390,
      maintainerId: 152498,
      issuer: 15368,
      appId: null,
      releaseId: null,
      installationId: null,
      secretFile: null,
      keyFile: null,
      providerKeyFile: null,
      database: null,
      approvalsFile: null,
      port: null,
      model: null,
      maxDailyRequests: null,
      maxBytes: null,
      maxOutputTokens: null,
    },
  };
}
export async function candidate(api, config, number) {
  const pr = await api("pulls/" + number);
  verify(
    pr.number === number &&
      pr.base.repo.id === config.repoId &&
      pr.base.ref === "main" &&
      pr.head.repo.id === config.repoId &&
      pr.user.id === config.maintainerId &&
      pr.state === "open",
  );
  const rev = revision({
    repoId: config.repoId,
    sourceRepoId: pr.head.repo.id,
    prNumber: number,
    baseSha: pr.base.sha,
    headSha: pr.head.sha,
  });
  const { digest } = await changes(api, rev, config.maxBytes);
  return {
    ...rev,
    digest,
    maintainerId: config.maintainerId,
    disclosure: false,
    visible: null,
    documentation: "",
    expiresAt: null,
  };
}
if (import.meta.main) {
  const [path, number] = process.argv.slice(2);
  if (!path) console.log(JSON.stringify(templates(), null, 2));
  else {
    const config = JSON.parse(readFileSync(path, "utf8"));
    const api = await installation(config, readFileSync(config.keyFile));
    console.log(
      JSON.stringify(await candidate(api, config, Number(number)), null, 2),
    );
  }
}
