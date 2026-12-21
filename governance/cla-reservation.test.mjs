import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reservations } from "./cla-reservation.mjs";

test("concurrent processes and restarted workers cannot reuse a reserved role", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cla-reserve-"));
  try {
    const program = `
 import {DatabaseSync} from "node:sqlite";
 import {reservations} from ${JSON.stringify(new URL("./cla-reservation.mjs", import.meta.url).href)};
 const db=new DatabaseSync(process.argv[1]);
 db.exec("PRAGMA busy_timeout=5000");
 const claim=reservations((sql,...values)=>db.prepare(sql).all(...values));
 const result=claim(process.argv[2],process.argv[3]);
 db.close();
 process.exitCode=result?0:2;`;
    function run(id, role) {
      return new Promise((resolve, reject) => {
        const child = spawn(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            program,
            join(dir, "test.db"),
            id,
            role,
          ],
          { stdio: "ignore" },
        );
        child.on("error", reject);
        child.on("exit", resolve);
      });
    }
    for (const role of ["reader", "merge", "intake"]) {
      assert.deepEqual(
        (await Promise.all([run("7", role), run("7", role)])).sort(),
        [0, 2],
      );
      assert.equal(await run("7", role), 2);
      assert.equal(await run("8", role), 0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("unknown storage outcomes cannot authorize or retry a claim", () => {
  let writes = 0;
  const claim = reservations((sql) => {
    if (sql.startsWith("INSERT")) {
      writes++;
      throw Error("unknown");
    }
  });
  for (const args of [
    ["1", "merge"],
    ["01", "reader"],
    ["1", "other"],
  ])
    assert.throws(() => claim(...args));
  assert.equal(writes, 1);
});
