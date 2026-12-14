import { createHmac, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decide, preflight } from "./decision.mjs";
import { id, matches, pages, publish, revision, snapshot } from "./github.mjs";

// Serialize check writes separately so a slow review cannot delay revocation.
const writes = new Map(),
  reviews = new Map(),
  active = new Set();
async function serial(queue, repoId, work) {
  const task = (queue.get(repoId) ?? Promise.resolve()).then(work);
  const tail = task.catch(() => {});
  queue.set(repoId, tail);
  try {
    return await task;
  } finally {
    if (queue.get(repoId) === tail) queue.delete(repoId);
  }
}

async function invalidate(client, rev) {
  for (const item of active) {
    if (
      item.rev.repoId === rev.repoId &&
      (item.rev.prNumber === rev.prNumber || item.rev.headSha === rev.headSha)
    )
      active.delete(item);
  }
  await publish(client, rev, "failure");
}

export async function reconcile(repoId, prNumber, client) {
  return sweep(repoId, [prNumber], client);
}

async function sweep(repoId, numbers, client) {
  if (!id(repoId) || repoId !== client.config.repoId || !numbers.every(id))
    throw Error("Unknown target");
  const batch = [];
  try {
    await serial(writes, repoId, async () => {
      const failures = [];
      for (const prNumber of numbers) {
        try {
          const read = async () => {
            const pr = await client.read(repoId, prNumber);
            if (pr.repoId !== repoId || pr.prNumber !== prNumber)
              throw Error("Mismatched PR");
            return pr;
          };
          const pr = await read();
          const rev = revision(pr);
          await invalidate(client, rev);
          const item = { rev, pr, read };
          active.add(item);
          batch.push(item);
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length)
        throw new AggregateError(failures, "Incomplete invalidation");
    });
    await Promise.all(
      batch.map((item) =>
        serial(reviews, repoId, () => evaluate(item, client)),
      ),
    );
  } finally {
    for (const item of batch) active.delete(item);
  }
}

async function evaluate(item, client) {
  if (!active.has(item) || !client.review) return;
  const { rev, pr, read } = item;
  const before = await snapshot(client, pr);
  if (!active.has(item) || preflight({ ...before, now: client.now() }).length)
    return;
  const diff = await client.diff?.({ ...rev });
  if (!active.has(item)) return;
  const automated = await client.review({ ...rev }, diff);
  if (!active.has(item)) return;
  const current = await read();
  if (matches(rev, current)) {
    const after = await snapshot(client, current);
    if (!isDeepStrictEqual(before, after)) return;
  }
  await serial(writes, rev.repoId, async () => {
    if (!active.has(item)) return;
    const last = await read();
    if (!matches(rev, last)) await invalidate(client, revision(last));
    else if (
      matches(rev, current) &&
      isDeepStrictEqual(current, last) &&
      !decide({ ...before, automated, now: client.now() }).length
    ) {
      if (!client.evidence) return publish(client, rev, "success");
      try {
        await publish(client, rev, "success");
        const observed = await read();
        if (
          matches(rev, observed) &&
          isDeepStrictEqual(before, await snapshot(client, observed)) &&
          automated.expiresAt > client.now()
        )
          return;
      } catch {
        await invalidate(client, rev);
        throw Error("Policy publication could not be verified");
      }
      await invalidate(client, rev);
    }
  });
}

// Also used by the scheduler and by the authenticated CLA change feed.
export async function refresh(repoId, client) {
  if (!id(repoId) || repoId !== client.config.repoId)
    throw Error("Unknown installation");
  const open = await pages(client, repoId, null, "open");
  await sweep(repoId, open, client);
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
