import { labHandoff } from "./cla-lab.mjs";
import { withStorage } from "./cla-storage.mjs";
import { syntheticRoundTrip } from "./cla-synthetic.mjs";

function check(ok) {
  if (!ok) throw Error("R2 rehearsal failed");
}

export async function rehearse(env, run, report, request) {
  check(
    env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.CLA_REHEARSAL_BUCKET === "kubecmdr-cla-rehearsal" &&
      env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY,
  );
  try {
    await withStorage(
      "rehearsal",
      env,
      syntheticRoundTrip,
      run,
      report,
      labHandoff(env, request),
    );
  } catch {
    throw Error("R2 rehearsal failed");
  }
}
if (import.meta.main) {
  try {
    await rehearse(process.env, undefined, console.error);
    if (process.env.CLA_LAB_HANDOFF)
      console.log(
        "Synthetic withdrawal blocked the first grant. The lab App merged the pinned PR after a fresh grant and the slot was suspended.",
      );
    console.log(
      "Synthetic GitHub confirmation, R2 coverage, decision withdrawal during download, both conditional write orders, two signed relay rounds, temporary session isolation and cleanup passed.",
    );
  } catch {
    console.error(
      "R2 rehearsal failed. Inspect the rehearsal prefix privately.",
    );
    process.exitCode = 1;
  }
}
