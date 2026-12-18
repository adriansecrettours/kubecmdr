// Shared transport. Only the synthetic mode can delete objects.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { r2Store } from "./cla-r2.mjs";

function check(ok) {
  if (!ok) throw Error("CLA storage unavailable");
}

export async function withStorage(
  mode,
  env,
  work,
  run = promisify(execFile),
  report = () => {},
) {
  const synthetic = mode === "rehearsal";
  check(synthetic || mode === "intake" || mode === "reader");
  const dir = await mkdtemp(join(tmpdir(), "cla-test-"));
  const temporary = () => join(dir, randomBytes(16).toString("hex"));
  const prefix = synthetic
    ? "rehearsal/" + randomBytes(16).toString("hex") + "/"
    : "";
  const created = new Set();
  let stage = "Verification failed.";
  let uncertainWrite = false;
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
      check(
        /^v1\/(acceptance|blocked)\/[a-f0-9]{64}$/.test(Key) ||
          (mode === "reader" &&
            operation === "get-object" &&
            /^v1\/(decisions|withdrawn)\/[a-f0-9]{64}$/.test(Key)),
      );
      check(
        operation === "get-object" ||
          (operation === "put-object" && mode !== "reader") ||
          (operation === "delete-object" && synthetic && created.has(Key)),
      );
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
      const file = temporary();
      await writeFile(file, Body, { mode: 0o600, flag: "wx" });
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
        uncertainWrite = true;
        stage = error.stderr?.includes(
          "(AccessDenied) when calling the PutObject",
        )
          ? "Write denied."
          : "Write failed.";
        throw error;
      } finally {
        await rm(file, { force: true });
      }
    }
    async getObject({ Key }) {
      const file = temporary();
      try {
        await this.call("get-object", Key, "--range", "bytes=0-2048", file);
        const data = await readFile(file);
        return {
          ContentLength: data.length,
          Body: { transformToString: async () => data.toString() },
        };
      } catch (error) {
        if (error.stderr?.includes("(NoSuchKey) when calling the GetObject"))
          throw { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } };
        stage = "Read failed.";
        throw error;
      } finally {
        await rm(file, { force: true });
      }
    }
  }

  try {
    const store = r2Store({ S3, accountId: env.R2_ACCOUNT_ID, credentials });
    if (mode === "reader") {
      async function requireUnblocked(digest) {
        const path = temporary();
        try {
          await client.call(
            "get-object",
            "v1/withdrawn/" + digest,
            "--range",
            "bytes=0-0",
            path,
          );
        } catch (error) {
          if (
            error.code === 254 &&
            !error.signal &&
            !error.killed &&
            typeof error.stderr === "string" &&
            /^An error occurred \(NoSuchKey\) when calling the GetObject operation: [^\r\n]+$/.test(
              error.stderr.trim(),
            )
          )
            return;
        } finally {
          await rm(path, { force: true });
        }
        throw Error("CLA storage unavailable");
      }
      // Separate capability. Never expose a bucket listing or arbitrary key.
      return await work({ lookup: store.lookup }, async (digest) => {
        check(typeof digest === "string" && /^[a-f0-9]{64}$/.test(digest));
        const path = temporary();
        try {
          await requireUnblocked(digest);
          await client.call(
            "get-object",
            "v1/decisions/" + digest,
            "--range",
            "bytes=0-262144",
            path,
          );
          const data = await readFile(path);
          check(data.length <= 262144);
          await requireUnblocked(digest);
          return data;
        } catch {
          throw Error("CLA storage unavailable");
        } finally {
          await rm(path, { force: true });
        }
      });
    }
    if (!synthetic) return await work(store);
    let clean = true;
    let passed = false;
    try {
      await work(store);
      passed = created.size === 2;
    } finally {
      const failure = passed ? "Cleanup failed." : stage;
      for (const Key of created) {
        try {
          await client.call("delete-object", Key);
        } catch {
          clean = false;
          continue;
        }
        try {
          await client.getObject({ Key });
          clean = false;
        } catch (error) {
          if (error.name !== "NoSuchKey") clean = false;
        }
      }
      if (!passed || !clean || uncertainWrite) {
        const confirmed = clean && !uncertainWrite && created.size > 0;
        report(
          failure +
            (confirmed
              ? " Created objects verified absent."
              : " Cleanup unconfirmed."),
        );
      }
    }

    check(passed && clean && !uncertainWrite);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
