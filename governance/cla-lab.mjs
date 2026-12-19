// One disposable, signed lab PR. No target, URL or branch comes from a dispatch.
import { createHash } from "node:crypto";
const repo = "dadasco/kubecmdr-policy-rehearsal";
const head = "45b96060e281d13561846e3537f5616c362c084d";
const base = "8cd09289ab905244ec440840bffce5b4b99c98e5";
const pull = "/repos/" + repo + "/pulls/10";
function check(ok) {
  if (!ok) throw Error("Lab handoff unavailable");
}
function target(r) {
  return r?.id === 1496718664 && r.full_name === repo;
}
export function labHandoff(env, request = fetch) {
  if (!env.CLA_LAB_HANDOFF) return;
  const { token, run, main } = JSON.parse(env.CLA_LAB_HANDOFF);
  check(
    typeof token === "string" &&
      token.length > 0 &&
      typeof run === "string" &&
      /^[1-9][0-9]+$/.test(run) &&
      run === env.GITHUB_RUN_ID &&
      typeof main === "string" &&
      /^[a-f0-9]{40}$/.test(main) &&
      main === env.GITHUB_SHA,
  );
  let sent = false;
  async function api(path, body) {
    const response = await request("https://api.github.com" + path, {
      method: body ? "PUT" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
        "User-Agent": "kubecmdr-cla-lab",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    check(response.status === 200);
    return response.json();
  }
  async function current() {
    const p = await api(pull);
    check(
      p.id === 5917185689 &&
        p.number === 10 &&
        p.user.id === 152498 &&
        target(p.base.repo) &&
        target(p.head.repo) &&
        p.base.ref === "codex/cla-order-base-1219" &&
        p.head.ref === "codex/cla-order-head-1219" &&
        p.head.sha === head &&
        p.commits === 1 &&
        p.changed_files === 1,
    );
    return p;
  }
  return {
    decision(binding) {
      return createHash("sha256")
        .update(
          JSON.stringify([
            "cla-lab/v1",
            repo,
            10,
            base,
            head,
            run,
            main,
            binding,
          ]),
        )
        .digest("hex");
    },
    async ready() {
      const scope = await api("/installation/repositories");
      check(
        scope.total_count === 1 &&
          scope.repositories.length === 1 &&
          target(scope.repositories[0]),
      );
      const p = await current();
      check(
        !sent &&
          p.base.sha === base &&
          p.state === "open" &&
          p.draft === false &&
          p.merged === false &&
          p.mergeable === true &&
          p.auto_merge === null,
      );
    },
    async submit() {
      check(!sent);
      sent = true;
      const reply = await api(pull + "/merge", {
        sha: head,
        merge_method: "merge",
      });
      check(
        reply.merged === true &&
          typeof reply.sha === "string" &&
          /^[a-f0-9]{40}$/.test(reply.sha),
      );
      const p = await current();
      check(
        p.state === "closed" &&
          p.merged === true &&
          p.merged_by.id === 370905790 &&
          p.merge_commit_sha === reply.sha,
      );
    },
  };
}
