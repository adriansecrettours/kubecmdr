// Offline only. The operator independently verifies the private tree and tip.
// The reader receives a separate, uncached GitHub REST client with no writes.
import { createHash, randomBytes } from "node:crypto";
import { id } from "./github.mjs";
const name = "CLA_APPROVAL_WINDOW";
const path =
  "/repos/dadasco/kubecmdr/environments/cla-reader/variables/" + name;
function check(ok) {
  if (!ok) throw Error("CLA approval window unavailable");
}
function value(tip, issued, nonce) {
  check(typeof tip === "string" && /^[a-f0-9]{40}$/.test(tip) && id(issued));
  const commitment = createHash("sha256")
    .update(["kubecmdr/approval-window/v1", issued, nonce, tip].join("/"))
    .digest("hex");
  return ["v1", issued, nonce, commitment].join(".");
}
export function approvalValue(verifiedTip, issued) {
  return value(verifiedTip, issued, randomBytes(32).toString("hex"));
}

// Construct once per evaluation and share across both coverage challenges.
// A failure permanently closes this instance, even after service recovery.
export function approvalWindow({ expected, now, get, recoveryCutoff }) {
  let cutoff,
    pinned,
    updated,
    last = 0,
    failed = false,
    busy = false;
  async function currentCommit() {
    try {
      check(!failed && !busy);
      busy = true;
      const start = now();
      check(id(start) && start >= last);
      // Outside the restored store. During recovery the source must refuse
      // reads, then return a strictly newer floor before signing resumes.
      const floor = await recoveryCutoff();
      cutoff ??= floor;
      check(id(floor) && floor === cutoff && floor < start);
      const result = await get(path);
      check((await recoveryCutoff()) === cutoff);
      const end = now();
      check(!failed && id(end) && end >= start && result.name === name);
      const raw = result.value;
      const changed = Date.parse(result.updated_at);
      check(
        typeof result.updated_at === "string" && id(changed) && changed <= end,
      );
      updated ??= changed;
      check(updated === changed);
      check(typeof raw === "string" && raw.length <= 150);
      const [, stamp, nonce] = raw.split(".");
      const issued = Number(stamp);
      check(
        typeof nonce === "string" &&
          /^[a-f0-9]{64}$/.test(nonce) &&
          raw === value(expected, issued, nonce) &&
          issued > cutoff &&
          issued <= start &&
          end - issued < 60000,
      );
      pinned ??= raw;
      check(raw === pinned);
      last = end;
      busy = false;
      return expected;
    } catch {
      failed = true;
      throw Error("CLA approval window unavailable");
    }
  }
  // This identifier only binds a proof. Always re-read the live window
  // before and after consuming it, even when the private tip is unchanged.
  currentCommit.binding = () => {
    const time = now();
    if (
      failed ||
      busy ||
      !pinned ||
      !id(time) ||
      time < last ||
      time - Number(pinned.split(".")[1]) >= 60000
    ) {
      failed = true;
      check(false);
    }
    last = time;
    // A fresh reader must also reject a signature from a rewritten window
    // or a different recovery epoch, even if the raw value is identical.
    return createHash("sha256")
      .update(
        JSON.stringify(["kubecmdr/cla-binding/v2", pinned, updated, cutoff]),
      )
      .digest("hex");
  };
  currentCommit.deadline = () => {
    currentCommit.binding();
    return Number(pinned.split(".")[1]) + 60000;
  };
  return currentCommit;
}
