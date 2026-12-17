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
      default_events: [],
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
      reviewer: "Native Codex",
      repoId: 1493706001,
      organizationId: 206176390,
      maintainerId: 152498,
      issuer: 15368,
      appId: 6214250,
      releaseId: 6214253,
      installationId: null,
    },
  };
}
if (import.meta.main) console.log(JSON.stringify(templates(), null, 2));
