import { controller, names } from "./laptop.mjs";
// No workflow activation. A trusted reader must independently authenticate both open,
// non-draft PRs to main, the complete source participants, the Git trees,
// the maintainer's pinned signature and the latest review. Never use PR
// descriptions or contributor-supplied flags as evidence.
import { isDeepStrictEqual } from "node:util";
import { readCoverage, verifyComments } from "./cla-coverage.mjs";
import { integrationDecision, slot } from "./cla-order.mjs";
import { authorityPreview, reconcileMerge } from "./cla-merge-audit.mjs";
import { withStorage } from "./cla-storage.mjs";
import { desiredRules, drift } from "./rules.mjs";
import { declaration } from "./declaration.mjs";
import { id, matches, revision } from "./github.mjs";

const owner = 152498;
// This linked account is never an independent reviewer. A login, email,
// branch name or PR declaration cannot opt another contributor into this rule.
export const linkedAuthor = 279047136;

export function reviewBinding(approval) {
  if (approval.state === "CODEX_VERIFIED") {
    const digest = approval.native?.digest;
    requireEvidence(
      typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest),
    );
    return "codex:" + digest;
  }
  requireEvidence(approval.state === "APPROVED" && id(approval.reviewId));
  return approval.reviewId;
}
const repository = 1493706001;
function requireEvidence(value) {
  if (!value) throw Error("Unverified integration provenance");
}
export function integrationProvenance(data, now) {
  const source = revision(data.source),
    target = revision(data.target);
  const { contributors, request, wrapper, approval, sourceComparison } = data;
  requireEvidence(
    data.targetAuthor === owner &&
      data.targetBranch === "cla-integration/" + source.prNumber &&
      data.sourceOpen === true &&
      data.targetOpen === true &&
      source.repoId === repository &&
      source.sourceRepoId !== repository &&
      target.repoId === repository &&
      target.sourceRepoId === repository &&
      source.prNumber !== target.prNumber &&
      source.baseSha === data.main &&
      target.baseSha === data.main &&
      new Set([data.main, source.headSha, target.headSha]).size === 3 &&
      sourceComparison.status === "ahead" &&
      sourceComparison.mergeBase === data.main,
  );
  requireEvidence(
    contributors instanceof Set &&
      contributors.has(data.sourceAuthor) &&
      [...contributors].every(id) &&
      !contributors.has(owner) &&
      id(now) &&
      matches(source, approval) &&
      approval.dismissed === false &&
      id(approval.expiresAt) &&
      approval.expiresAt > now,
  );
  if (contributors.has(linkedAuthor)) {
    requireEvidence(
      contributors.size === 1 &&
        data.sourceAuthor === linkedAuthor &&
        data.forkOwner === linkedAuthor &&
        data.committers instanceof Set &&
        data.committers.size === 1 &&
        data.committers.has(linkedAuthor) &&
        approval.state === "CODEX_VERIFIED" &&
        matches(target, approval.native) &&
        !Object.hasOwn(approval, "reviewId") &&
        !Object.hasOwn(approval, "reviewerId"),
    );
    reviewBinding(approval);
  } else {
    requireEvidence(
      approval.state === "APPROVED" &&
        approval.reviewerId === owner &&
        !Object.hasOwn(approval, "native"),
    );
  }
  for (const commit of [request, wrapper]) {
    requireEvidence(
      commit.verified === true &&
        commit.signerId === owner &&
        commit.authorId === owner &&
        commit.committerId === owner &&
        commit.tree === data.sourceTree &&
        Array.isArray(commit.parents),
    );
  }
  // The PR number only becomes available after opening a draft.
  // Bind the new, empty consent commit to the original signed merge.
  const requests = request.message
    .split(/\r?\n/)
    .filter((line) => /^\s*Review-Request\s*:/i.test(line));
  requireEvidence(
    request.sha === target.headSha &&
      request.parents.length === 1 &&
      request.parents[0] === wrapper.sha &&
      requests.length === 1 &&
      requests[0] === "Review-Request: " + target.prNumber &&
      !/co-authored-by\s*:/i.test(request.message) &&
      declaration(target, owner, request.message).engine === "native",
  );
  // Only a signed two-parent merge whose full tree equals the reviewed tip.
  // Authorship stays in the original DAG. No conflict edits or extra commits.
  requireEvidence(
    typeof wrapper.sha === "string" &&
      /^[a-f0-9]{40}$/.test(wrapper.sha) &&
      ![data.main, source.headSha, target.headSha].includes(wrapper.sha) &&
      wrapper.parents.length === 2 &&
      wrapper.parents[0] === data.main &&
      wrapper.parents[1] === source.headSha &&
      typeof data.sourceTree === "string" &&
      /^[a-f0-9]{40}$/.test(data.sourceTree) &&
      wrapper.message ===
        "Integrate external PR #" +
          source.prNumber +
          " from repository " +
          source.sourceRepoId +
          " at " +
          source.headSha,
  );
  return {
    source,
    target,
    contributors: [...contributors].sort((a, b) => a - b),
  };
}

// No merge capability. A final authorization must still order withdrawals
// against the joint source and target, with an independent live window.
export async function integrationCoverage(io) {
  return (await snapshot(io)).bound;
}
export async function snapshot({ read, provider }) {
  try {
    const start = provider.now();
    const original = structuredClone(await read());
    const bound = integrationProvenance(original, start);
    const owners = original.owners;
    requireEvidence(
      owners instanceof Map &&
        owners.size === bound.contributors.length &&
        bound.contributors.every(
          (key) =>
            owners.has(key) &&
            (owners.get(key) === null || id(owners.get(key))),
        ),
    );
    const agreement = provider.agreement;
    let last = start;
    let prior;
    for (let i = 0; i < 2; i++) {
      const receipts = await readCoverage(bound.source, provider);
      requireEvidence(
        receipts.length === bound.contributors.length &&
          receipts.every(
            (r) => owners.has(r.id) && owners.get(r.id) === r.organizationId,
          ),
      );
      if (prior) requireEvidence(isDeepStrictEqual(prior, receipts));
      prior = receipts;
      const current = await read();
      const end = provider.now();
      requireEvidence(
        id(end) &&
          end >= last &&
          end - start < 60000 &&
          provider.agreement === agreement &&
          isDeepStrictEqual(current, original) &&
          isDeepStrictEqual(integrationProvenance(current, end), bound) &&
          prior.every(
            (r) => r.expiresAt > end && (!r.grant || r.grant.expiresAt > end),
          ),
      );
      last = end;
    }
    return { bound, original, prior, agreement, last };
  } catch {
    throw Error("Integration coverage unavailable");
  }
}

// Simulate the last conditional write. Never submit to GitHub or return a
// portable authorization. Unknown write outcomes require reconciliation.
export async function rehearseIntegration(io) {
  await authorize(io);
}

async function authorize(io, submit, expected) {
  try {
    const prior = slot(await io.store.read());
    requireEvidence(prior.status === "open" && !prior.relay);
    const start = io.provider.now();
    const control = structuredClone(await io.control());
    const verified = io.attestation
      ? await (
          await import("./cla-coordinator.mjs")
        ).attestSnapshot(io, control, prior)
      : await snapshot(io);
    const { bound, original, agreement, last } = verified;
    const receipts = verified.prior;
    const { source, target } = bound;
    const requirements = desiredRules(6214250, 6214253).main.rules.find(
      (r) => r.type === "required_status_checks",
    ).parameters.required_status_checks;
    // A trusted adapter must obtain these rows from laptopEvidence with
    // external=true for the integration, never from the source or a PR body.
    const { guest } = control;
    requireEvidence(
      Array.isArray(guest) &&
        guest.length === names.length &&
        names.every((name) =>
          guest.some(
            (row) =>
              row.name === name &&
              matches(target, row) &&
              row.controller === controller &&
              row.external === true &&
              row.verified === true &&
              row.conclusion === "success" &&
              id(row.runId) &&
              id(row.jobId) &&
              row.runId === guest[0].runId &&
              row.jobId === guest[0].jobId,
          ),
        ),
    );
    const checks = control.checks;
    requireEvidence(
      Array.isArray(checks) &&
        checks.length === 6 &&
        new Set(checks.map((c) => c.id)).size === 6 &&
        requirements.every(({ context, integration_id }) =>
          checks.some(
            (c) =>
              c.name === context &&
              c.issuer === integration_id &&
              id(c.id) &&
              c.verified === true &&
              c.conclusion === "success" &&
              matches(target, c),
          ),
        ),
    );
    const { binding, tip } = control;
    requireEvidence(
      binding === prior.binding &&
        isDeepStrictEqual(await io.control(), control),
    );
    const decision = integrationDecision({
      source,
      scope: target,
      agreement,
      tip,
      binding,
    });
    if (submit) requireEvidence(decision === expected);
    const valid = (lower) => {
      const time = io.provider.now();
      requireEvidence(
        id(start) &&
          id(time) &&
          time >= lower &&
          last >= start &&
          time - start < 60000 &&
          id(control.expiresAt) &&
          time < control.expiresAt &&
          original.approval.expiresAt > time &&
          agreement === io.provider.agreement &&
          (io.attestation
            ? time < verified.deadline
            : receipts.every(
                (r) =>
                  r.expiresAt > time && (!r.grant || r.grant.expiresAt > time),
              )),
      );
      return time;
    };
    requireEvidence(isDeepStrictEqual(await io.read(), original));
    // A comment can be edited while the final checks are being read.
    // Re-read the live comments and their withdrawal markers before the CAS.
    let current = prior;
    if (io.attestation) current = await verified.refresh();
    else await verifyComments(receipts, io.provider);
    requireEvidence(isDeepStrictEqual(await io.read(), original));
    const before = valid(last);
    requireEvidence(
      (await io.store.replace(current, {
        ...prior,
        status: "consumed",
        decision,
      })) === true,
    );
    const observed = slot(await io.store.read());
    requireEvidence(
      observed.binding === binding && observed.decision === decision,
    );
    requireEvidence(
      isDeepStrictEqual(await io.control(), control) &&
        isDeepStrictEqual(await io.read(), original),
    );
    valid(before);
    if (submit) {
      requireEvidence(observed.status === "consumed");
      return await submit(
        { source, scope: target, agreement, tip, binding },
        original.sourceTree,
      );
    }
  } catch {
    throw Error(
      submit
        ? "Merge unconfirmed. Reconcile before any new attempt."
        : "Integration rehearsal unavailable",
    );
  }
}

// No dispatch entry point. Only a protected coordinator may provide the
// authenticated readers, independently pinned authority ID and scoped token.
// Keep the original PR evidence and the six-check rule separate from the
// authority rule. Never turn a consumed decision into a reusable permit.
export async function mergeIntegration(
  io,
  env,
  token,
  authority,
  expected,
  send = fetch,
  run,
) {
  const ids = {
    policy: 6214250,
    release: 6214253,
    merger: 6296080,
    bot: 371003947,
    main: 29527607,
    authority,
  };
  const plan = authorityPreview(ids);
  requireEvidence(typeof io.audit === "function");
  requireEvidence(typeof token === "string" && token.length > 0);
  const scope = await send("https://api.github.com/installation/repositories", {
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      "User-Agent": "kubecmdr-cla-merge",
    },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  requireEvidence(scope.status === 200);
  const listing = await scope.json();
  const [repo] = listing.repositories;
  requireEvidence(
    listing.total_count === 1 &&
      listing.repositories.length === 1 &&
      repo.id === repository &&
      repo.full_name === "dadasco/kubecmdr" &&
      repo.owner.id === 206176390 &&
      repo.fork === false &&
      repo.archived === false,
  );
  const control = async () => {
    const state = await io.control();
    const rules = await io.rules();
    requireEvidence(drift(plan, rules).length === 0);
    for (const name of ["main", "authority"]) {
      const rule = rules[name];
      requireEvidence(
        rule.id === ids[name] &&
          rule.source_type === "Repository" &&
          rule.source === "dadasco/kubecmdr",
      );
    }
    return state;
  };
  return withStorage(
    "merge",
    env,
    (store) =>
      authorize(
        { ...io, store, control },
        async (attempt, tree) => {
          const target = attempt.scope;
          const url =
            "https://api.github.com/repos/dadasco/kubecmdr/pulls/" +
            target.prNumber +
            "/merge";
          const reply = await send(url, {
            method: "PUT",
            headers: {
              Authorization: "Bearer " + token,
              "User-Agent": "kubecmdr-cla-merge",
              "Content-Type": "application/json",
            },
            redirect: "error",
            signal: AbortSignal.timeout(15000),
            body: JSON.stringify({
              sha: target.headSha,
              merge_method: "merge",
            }),
          });
          requireEvidence(reply.status === 200);
          const result = await reply.json();
          requireEvidence(
            result.merged === true &&
              typeof result.sha === "string" &&
              /^[a-f0-9]{40}$/.test(result.sha) &&
              !/^0+$/.test(result.sha) &&
              ![target.baseSha, target.headSha].includes(result.sha),
          );
          // Never treat a successful PUT as proof of the committed tree or
          // enforcement. Never repeat the PUT if GitHub readback lags.
          const evidence = structuredClone(
            await io.audit(target.prNumber, result.sha),
          );
          const rules = await io.rules();
          const record = await store.read();
          requireEvidence(
            evidence.branch === result.sha &&
              evidence.head.commit.tree.sha === tree &&
              reconcileMerge(ids, {
                ...evidence,
                attempt,
                record,
                rules: { ...rules, suite: evidence.suite },
              }) === "merged",
          );
          return result.sha;
        },
        expected,
      ),
    run,
  );
}
