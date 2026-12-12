import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decide } from "./decision.mjs";
import { id, matches, pages, publish, revision, snapshot } from "./github.mjs";

// A check belongs to a SHA. Serialize even different PRs in the repository.
const queues = new Map();
export async function reconcile(repoId, prNumber, client) {
  if (!id(repoId) || !id(prNumber) || repoId !== client.config.repoId)
    throw Error("Unknown target");
  const task = (queues.get(repoId) ?? Promise.resolve()).then(() =>
    evaluate(repoId, prNumber, client),
  );
  const tail = task.catch(() => {});
  queues.set(repoId, tail);
  try {
    await task;
  } finally {
    if (queues.get(repoId) === tail) queues.delete(repoId);
  }
}

async function evaluate(repoId, prNumber, client) {
  async function read() {
    const pr = await client.read(repoId, prNumber);
    if (pr.repoId !== repoId || pr.prNumber !== prNumber)
      throw Error("Mismatched PR");
    return pr;
  }
  const pr = await read();
  const rev = revision(pr);
  await publish(client, rev, "failure");
  if (!client.review) return;
  const before = await snapshot(client, pr);
  const diff = await client.diff?.({ ...rev });
  const automated = await client.review({ ...rev }, diff);
  const current = await read();
  if (!matches(rev, current)) {
    await publish(client, revision(current), "failure");
    return;
  }
  const after = await snapshot(client, current);
  if (!isDeepStrictEqual(before, after)) return;
  const last = await read();
  if (!matches(rev, last)) await publish(client, revision(last), "failure");
  else if (
    isDeepStrictEqual(current, last) &&
    !decide({ ...after, automated, now: client.now() }).length
  )
    await publish(client, rev, "success");
}

// Also used by the scheduler and by the authenticated CLA change feed.
export async function refresh(repoId, client) {
  if (!id(repoId) || repoId !== client.config.repoId)
    throw Error("Unknown installation");
  const open = await pages(client, repoId, null, "open");
  await Promise.all(open.map((number) => reconcile(repoId, number, client)));
}

export async function webhook(raw, signature, client) {
  const { secret, repoId, appId } = client.config;
  if (
    !secret ||
    !Buffer.isBuffer(raw) ||
    typeof signature !== "string" ||
    !/^sha256=[a-f0-9]{64}$/.test(signature)
  )
    throw Error("Missing authentication");
  const mac = createHmac("sha256", secret).update(raw).digest();
  if (!timingSafeEqual(mac, Buffer.from(signature.slice(7), "hex")))
    throw Error("Invalid signature");
  const body = JSON.parse(raw);
  if (
    body.repository?.id !== repoId ||
    (await client.claim(signature)) !== true
  )
    throw Error("Unknown or repeated delivery");
  if (body.check_run?.app?.id === appId || body.check_suite?.app?.id === appId)
    return;
  await refresh(repoId, client);
}
