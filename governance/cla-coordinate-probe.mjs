import { createHash } from "node:crypto";
import { connect, identity } from "./cla-socket.mjs";

function check(valid) {
  if (!valid) throw Error("Coordinator diagnostic unavailable");
}

// Public test vectors only. No signing oracle, session, storage or merge capability.
export async function probe(
  env,
  role,
  authenticate = identity,
  dial = connect,
) {
  check(
    ["reader", "intake", "merge"].includes(role) &&
      env.GITHUB_JOB === "probe_" + role &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REPOSITORY_ID === "1493706001" &&
      /^[1-9]\d{0,15}$/.test(env.GITHUB_RUN_ID) &&
      /^[0-9a-f]{40}$/.test(env.GITHUB_SHA) &&
      env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
      env.GITHUB_WORKFLOW_REF ===
        "dadasco/kubecmdr/.github/workflows/cla-coordinate.yml@refs/heads/main" &&
      !Object.keys(env).some((name) =>
        /^(CLA_|R2_|POLICY_PRIVATE_KEY$)/.test(name),
      ),
  );
  const vector = (label, algorithm = "sha512") =>
    createHash(algorithm)
      .update(
        JSON.stringify([
          "kubecmdr/coordinator-probe/v1",
          env.GITHUB_RUN_ID,
          env.GITHUB_SHA,
          label,
        ]),
      )
      .digest(algorithm === "sha256" ? "hex" : "base64url");
  const token = await authenticate(env, role, false, true);
  const channel = await dial(role, token, false, true);
  try {
    // A first frame proves this socket owns the reservation before testing replay.
    const first = await channel.read();
    const duplicate = await dial(role, token, false, true);
    try {
      check((await duplicate.read()) === "reserved");
    } finally {
      duplicate.close();
    }
    const packet = vector("handoff");
    if (role === "intake") {
      check(first === "ready");
      channel.send(packet);
      check((await channel.read()) === "delivered");
      return;
    }
    if (role === "merge") check(first === packet);
    for (const round of [1, 2]) {
      const request = vector("request-" + round, "sha256");
      const reply = request + "." + vector("answer-" + round);
      if (role === "reader") {
        check((round === 1 ? first : await channel.read()) === request);
        channel.send(reply);
      } else {
        channel.send(request);
        check((await channel.read()) === reply);
      }
    }
  } finally {
    channel.close();
  }
}
if (import.meta.main)
  try {
    await probe(process.env, process.argv[2]);
    console.log(
      "Synthetic coordinator stage passed. Duplicate identity refused.",
    );
  } catch {
    console.error("Coordinator diagnostic unconfirmed.");
    process.exitCode = 1;
  }
