// Manual integration test. No production key paths or contributor inputs.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify, isDeepStrictEqual } from "node:util";
import { r2Store } from "./cla-r2.mjs";

function check(ok) {
  if (!ok) throw Error("R2 rehearsal failed");
}

export async function rehearse(env, run = promisify(execFile)) {
  check(
    env.GITHUB_REPOSITORY_ID === "1493706001" &&
      env.GITHUB_ACTOR_ID === "152498" &&
      env.GITHUB_REF === "refs/heads/main" &&
      env.GITHUB_RUN_ATTEMPT === "1" &&
      env.GITHUB_EVENT_NAME === "workflow_dispatch" &&
      env.R2_ACCESS_KEY_ID &&
      env.R2_SECRET_ACCESS_KEY,
  );
  const dir = await mkdtemp(join(tmpdir(), "cla-test-"));
  const file = join(dir, "body");
  const prefix = "rehearsal/" + randomBytes(16).toString("hex") + "/";
  const created = new Set();
  const credentials = {
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  };
  // Use the runner's installed AWS CLI. Never install packages in the secret step.
  let client;
  class S3 {
    constructor({ endpoint }) {
      client = this;
      this.endpoint = endpoint;
    }
    async call(operation, Key, ...args) {
      check(/^v1\/(acceptance|blocked)\/[a-f0-9]{64}$/.test(Key));
      return run(
        "aws",
        [
          "s3api",
          operation,
          "--endpoint-url",
          this.endpoint,
          "--bucket",
          "kubecmdr-cla",
          "--key",
          prefix + Key,
          ...args,
        ],
        {
          timeout: 15000,
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            AWS_REGION: "auto",
            AWS_MAX_ATTEMPTS: "1",
            AWS_EC2_METADATA_DISABLED: "true",
            AWS_REQUEST_CHECKSUM_CALCULATION: "WHEN_REQUIRED",
            AWS_ACCESS_KEY_ID: credentials.accessKeyId,
            AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
          },
        },
      );
    }
    async putObject({ Key, Body, IfNoneMatch }) {
      check(IfNoneMatch === "*");
      await writeFile(file, Body, { mode: 0o600 });
      try {
        await this.call(
          "put-object",
          Key,
          "--if-none-match",
          "*",
          "--body",
          file,
        );
        created.add(Key);
        return { $metadata: { httpStatusCode: 200 } };
      } catch (error) {
        if (
          error.stderr?.includes(
            "(PreconditionFailed) when calling the PutObject",
          )
        )
          throw { $metadata: { httpStatusCode: 412 } };
        throw error;
      }
    }
    async getObject({ Key }) {
      try {
        await this.call("get-object", Key, file);
      } catch (error) {
        if (error.stderr?.includes("(NoSuchKey) when calling the GetObject"))
          throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
        throw error;
      }
      const data = await readFile(file);
      return {
        ContentLength: data.length,
        Body: { transformToString: async () => data.toString() },
      };
    }
  }
  let passed = false;
  try {
    const store = r2Store({
      S3,
      accountId: env.R2_ACCOUNT_ID,
      credentials,
    });
    const record = {
      repoId: 1493706001,
      revision: "e".repeat(64),
      authorId: 42,
      commentId: 101,
      prNumber: 8,
      createdAt: 1800000000000,
      active: true,
      senderId: 42,
      nodeId: "IC_test",
    };
    const key = "1493706001/101";
    try {
      check(await store.insert(key, record));
      check(!(await store.insert(key, record)));
      check(isDeepStrictEqual(await store.lookup(key), record));
      await store.invalidate(key);
      check((await store.lookup(key)) === null && created.size === 2);
      passed = true;
    } finally {
      for (const Key of created) {
        try {
          await client.call("delete-object", Key);
          await client.getObject({ Key });
          passed = false;
        } catch (error) {
          if (error.name !== "NoSuchKey") passed = false;
        }
      }
    }
  } catch {
    passed = false;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  check(passed);
}

if (import.meta.main) {
  try {
    await rehearse(process.env);
    console.log("Synthetic R2 checks and cleanup passed.");
  } catch {
    console.error(
      "R2 rehearsal failed. Inspect the rehearsal prefix privately.",
    );
    process.exitCode = 1;
  }
}
