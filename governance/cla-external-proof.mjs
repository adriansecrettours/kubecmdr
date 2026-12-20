import { createHash } from "node:crypto";
import { approved } from "./cla-activation.mjs";
import { integrationProvenance } from "./cla-integration.mjs";
import { authorityPreview } from "./cla-merge-audit.mjs";
import { authorityState, ruleMessage } from "./cla-rule-proof.mjs";
import { id, matches } from "./github.mjs";
import { requireEvidence as check } from "./installation.mjs";
import { controller, names, privateId } from "./laptop.mjs";

const ids = {
  main: 29527607,
  authority: 30037113,
  policy: 6214250,
  release: 6214253,
  merger: 6296080,
  bot: 371003947,
};
const plan = authorityPreview(ids);

// Only the trusted local issuer may obtain a statement for signing. The
// verifier can reconstruct redacted lists, but never returns them unsigned.
async function snapshot(api, { run, data, guest, issued }, clock, issuer) {
  const [main, authority, effective] = await Promise.all([
    api("rulesets/" + ids.main),
    api("rulesets/" + ids.authority),
    api("rules/branches/main?per_page=100"),
  ]);
  const now = clock();
  const { source, target, contributors } = integrationProvenance(data, now);
  check(
    typeof run === "string" &&
      id(Number(run)) &&
      String(Number(run)) === run &&
      id(data.approval.reviewId) &&
      Date.parse(authority.updated_at) <= issued,
  );
  const rules = { main, authority };
  for (const name of ["main", "authority"]) {
    if (!issuer && !Object.hasOwn(rules[name], "bypass_actors"))
      rules[name] = {
        ...rules[name],
        bypass_actors: structuredClone(plan[name].bypass_actors),
      };
    check(Array.isArray(rules[name].bypass_actors));
  }
  const phase = await authorityState(async (path) => {
    if (path === "rules/branches/main?per_page=100") return effective;
    check(path === "rulesets/" + ids.authority);
    return rules.authority;
  }, true);
  check(phase !== "staged");
  check(
    Array.isArray(guest) &&
      guest.length === names.length &&
      names.every((name, i) => {
        const row = guest[i];
        return (
          row.name === name &&
          matches(target, row) &&
          row.controller === controller &&
          row.external === true &&
          row.verified === true &&
          row.conclusion === "success" &&
          id(row.runId) &&
          id(row.jobId) &&
          row.runId === guest[0].runId &&
          row.jobId === guest[0].jobId
        );
      }),
  );
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        run,
        source,
        target,
        data.targetBranch,
        data.sourceTree,
        data.sourceAuthor,
        contributors,
        data.approval.reviewId,
        approved.revision,
        approved.privacy,
        privateId,
        controller,
        names,
        guest[0].runId,
        guest[0].jobId,
        ruleMessage(rules.main, target, issued, now),
        phase,
      ]),
    )
    .digest("hex");
  return { message: "kubecmdr/cla/external-evidence/v1/" + digest, rules };
}

export async function externalStatement(api, context, clock = Date.now) {
  return (await snapshot(api, context, clock, true)).message;
}

export async function verifyExternalRules(
  api,
  context,
  verify,
  clock = Date.now,
) {
  const first = await snapshot(api, context, clock, false);
  check((await verify(first.message)) === true);
  const second = await snapshot(api, context, clock, false);
  check(first.message === second.message);
  return second.rules;
}
