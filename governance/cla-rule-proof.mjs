import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorityPreview } from "./cla-merge-audit.mjs";
import { id, revision } from "./github.mjs";
import { desiredRules, drift } from "./rules.mjs";
import { requireEvidence as check } from "./installation.mjs";

export const fingerprint = "6E9B6DB0FE2B2C1C3DEF834489EE65BA06C2D577";
const main = desiredRules(6214250, 6214253).main;
const path = "rulesets/29527607";
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}

// Only the local administrator issues this statement. The absence of a
// bypass field on that read must never be treated as an empty list.
export function ruleMessage(rule, target, issued, now) {
  const { prNumber, baseSha, headSha } = target;
  const rev = revision({
    repoId: 1493706001,
    sourceRepoId: 1493706001,
    prNumber,
    baseSha,
    headSha,
  });
  check(
    id(issued) &&
      id(now) &&
      issued <= now &&
      now - issued < 900000 &&
      baseSha !== headSha &&
      rule.id === 29527607 &&
      rule.source === "dadasco/kubecmdr" &&
      rule.source_type === "Repository" &&
      Object.hasOwn(rule, "bypass_actors") &&
      drift({ main }, { main: rule }).length === 0 &&
      typeof rule.updated_at === "string" &&
      Number.isFinite(Date.parse(rule.updated_at)) &&
      Date.parse(rule.updated_at) <= issued,
  );
  const {
    id: ruleId,
    node_id,
    name,
    target: kind,
    enforcement,
    conditions,
    rules,
    bypass_actors,
  } = rule;
  return JSON.stringify([
    "kubecmdr/cla/read-only-merged-pr/v1",
    rev,
    issued,
    Date.parse(rule.updated_at),
    canonical({
      ruleId,
      node_id,
      name,
      kind,
      enforcement,
      conditions,
      rules,
      bypass_actors,
    }),
  ]);
}

// Reconstruct the signed assertion if GitHub redacts the list. This does
// not establish the assertion until the detached signature verifies.
export async function verifySnapshot(
  api,
  target,
  issued,
  verify,
  clock = Date.now,
) {
  const read = async () => {
    const rule = await api(path);
    return ruleMessage(
      { bypass_actors: main.bypass_actors, ...rule },
      target,
      issued,
      clock(),
    );
  };
  const message = await read();
  check((await verify(message)) === true);
  check((await read()) === message);
}

// The public key comes from GitHub, never a PR or a user-supplied keyring.
// Pin the full armored bytes before invoking GnuPG. Keep the keyring isolated.
export function verifySignature(message, signature, keys) {
  const key = keys.find((k) => k.key_id === fingerprint.slice(-16))?.raw_key;
  check(
    typeof key === "string" &&
      createHash("sha256").update(key).digest("hex") ===
        "1879ed2cf538f26c4e87ab67821fdb30682793f64f449298cc0a982b1d72a998",
  );
  check(
    typeof signature === "string" && /^[A-Za-z0-9_-]{80,1024}$/.test(signature),
  );
  const data = Buffer.from(signature, "base64url");
  check(data.toString("base64url") === signature);
  const dir = mkdtempSync(join(tmpdir(), "cla-rules-"));
  try {
    const ring = join(dir, "trusted.gpg");
    const sig = join(dir, "proof.sig");
    const options = { stdio: ["pipe", "pipe", "pipe"], timeout: 10000 };
    execFileSync(
      "gpg",
      [
        "--no-options",
        "--homedir",
        dir,
        "--batch",
        "--output",
        ring,
        "--dearmor",
      ],
      { ...options, input: key },
    );
    writeFileSync(sig, data, { flag: "wx", mode: 0o600 });
    const status = execFileSync(
      "gpgv",
      ["--homedir", dir, "--keyring", ring, "--status-fd", "1", sig, "-"],
      { ...options, input: message },
    ).toString();
    const valid = status
      .split("\n")
      .filter((l) => l.startsWith("[GNUPG:] VALIDSIG "));
    check(valid.length === 1 && valid[0].split(" ")[2] === fingerprint);
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const authorityId = 30037113;
const expected = authorityPreview({
  main: 29527607,
  authority: authorityId,
  policy: 6214250,
  release: 6214253,
  merger: 6296080,
  bot: 371003947,
}).authority;

// Public readers may not see a disabled ruleset. Independently check the
// effective rules and sign the phase, so a staging signature cannot survive cutover.
export async function authorityState(api, admin = false) {
  const effective = await api("rules/branches/main?per_page=100");
  const updates = effective.filter((r) => r.type === "update");
  check(
    effective.length === main.rules.length + updates.length &&
      updates.length <= 1 &&
      main.rules.every((r) =>
        effective.some(
          (row) =>
            row.ruleset_id === 29527607 &&
            row.ruleset_source_type === "Repository" &&
            row.type === r.type,
        ),
      ),
  );
  const active = updates.length === 1;
  if (active)
    check(
      updates[0].ruleset_id === authorityId &&
        updates[0].ruleset_source_type === "Repository",
    );
  if (!active && !admin) return "staged";
  const live = await api("rulesets/" + authorityId);
  const plan = { ...expected, enforcement: active ? "active" : "disabled" };
  const seen = admin
    ? live
    : { bypass_actors: expected.bypass_actors, ...live };
  check(
    live.id === authorityId &&
      live.source_type === "Repository" &&
      live.source === "dadasco/kubecmdr" &&
      drift({ authority: plan }, { authority: seen }).length === 0,
  );
  if (!active) return "staged";
  const stamp = Date.parse(live.updated_at);
  check(id(stamp));
  return JSON.stringify([authorityId, stamp, canonical(plan)]);
}
export function mergeStatement(snapshot, branch, phase) {
  check(
    typeof branch === "string" &&
      branch.length > 0 &&
      branch !== "main" &&
      !/^cla-integration\//i.test(branch),
  );
  return JSON.stringify([
    "kubecmdr/maintainer-merge/v2",
    branch,
    phase,
    snapshot,
  ]);
}
