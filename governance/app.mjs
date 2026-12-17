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
  const [outcome] = await sweep(repoId, [prNumber], client);
  return outcome;
}

async function sweep(repoId, numbers, client, onStage) {
  if (!id(repoId) || repoId !== client.config.repoId || !numbers.every(id))
    throw Error("Unknown target");
  const batch = [];
  try {
    onStage?.("Check revocation");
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
    onStage?.("PR evaluation");
    const pending = batch.map((item) =>
      serial(reviews, repoId, () => evaluate(item, client)),
    );
    try {
      return await Promise.all(pending);
    } catch (error) {
      // Keep later reviews active until they settle. Report the first failure.
      await Promise.allSettled(pending);
      throw error;
    }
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
  const automated = await client.review({ ...rev }, before.impact.engine);
  if (!active.has(item)) return;
  const current = await read();
  if (matches(rev, current)) {
    const after = await snapshot(client, current);
    if (!isDeepStrictEqual(before, after)) return;
  }
  return serial(writes, rev.repoId, async () => {
    if (!active.has(item)) return;
    const last = await read();
    if (!matches(rev, last)) await invalidate(client, revision(last));
    else if (matches(rev, current) && isDeepStrictEqual(current, last)) {
      if (
        before.impact.engine === "codex" &&
        automated?.prompt &&
        automated.verified === true &&
        automated.conclusion === "failure" &&
        matches(rev, automated) &&
        automated.expiresAt > client.now()
      )
        return { prompt: automated.prompt };
      if (decide({ ...before, automated, now: client.now() }).length) return;
      if (!client.evidence && !before.cla.enabled)
        return publish(client, rev, "success");
      try {
        await publish(client, rev, "success");
        const observed = await read();
        if (
          matches(rev, observed) &&
          isDeepStrictEqual(before, await snapshot(client, observed)) &&
          // The same evidence may have expired while GitHub accepted the write.
          decide({ ...before, automated, now: client.now() }).length === 0
        )
          return true;
      } catch {
        await invalidate(client, rev);
        throw Error("Policy publication could not be verified");
      }
      await invalidate(client, rev);
    }
  });
}

// Reconcile every open PR from authoritative API reads.
export async function refresh(repoId, client, onStage) {
  if (!id(repoId) || repoId !== client.config.repoId)
    throw Error("Unknown installation");
  onStage?.("PR discovery");
  const open = await pages(client, repoId, null, "open");
  await sweep(repoId, open, client, onStage);
}
