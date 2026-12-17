// Disabled until activation. The protected job supplies the audited AWS SDK
// v3 S3 constructor and a credential restricted to this one private bucket.
import { createHash } from "node:crypto";
import { id } from "./github.mjs";

const Bucket = "kubecmdr-cla";
function requireValid(value) {
  if (!value) throw Error("CLA storage unavailable");
}
function digest(key) {
  requireValid(
    typeof key === "string" &&
      /^1493706001\/[1-9]\d{0,15}$/.test(key) &&
      id(Number(key.split("/")[1])),
  );
  return createHash("sha256").update(key).digest("hex");
}
function validate(key, r) {
  requireValid(
    r &&
      Object.keys(r).length === 9 &&
      [r.repoId, r.authorId, r.commentId, r.prNumber, r.createdAt].every(id) &&
      key === r.repoId + "/" + r.commentId &&
      r.senderId === r.authorId &&
      r.active === true &&
      typeof r.nodeId === "string" &&
      /^[A-Za-z0-9_+=/-]{1,256}$/.test(r.nodeId) &&
      typeof r.revision === "string" &&
      /^[a-f0-9]{64}$/.test(r.revision),
  );
  return r;
}
export function r2Store({ S3, accountId, credentials }) {
  requireValid(
    typeof accountId === "string" &&
      /^[a-f0-9]{32}$/.test(accountId) &&
      credentials?.accessKeyId &&
      credentials.secretAccessKey,
  );
  const client = new S3({
    endpoint: "https://" + accountId + ".eu.r2.cloudflarestorage.com",
    region: "auto",
    forcePathStyle: true,
    credentials,
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  async function create(Key, Body) {
    try {
      const result = await client.putObject({
        Bucket,
        Key,
        Body,
        ContentType: "application/json",
        IfNoneMatch: "*",
      });
      requireValid(result.$metadata.httpStatusCode === 200);
      return true;
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 412) return false;
      throw Error("CLA storage unavailable");
    }
  }
  async function read(Key) {
    try {
      const { Body, ContentLength } = await client.getObject({ Bucket, Key });
      requireValid(id(ContentLength) && ContentLength <= 2048);
      const text = await Body.transformToString();
      requireValid(Buffer.byteLength(text) === ContentLength);
      return text;
    } catch (error) {
      if (
        error?.name === "NoSuchKey" &&
        error.$metadata?.httpStatusCode === 404
      )
        return null;
      throw Error("CLA storage unavailable");
    }
  }
  // A separate marker always wins, even when deletion races a delayed insert.
  const blocked = async (suffix) =>
    (await read("v1/blocked/" + suffix)) !== null;
  return {
    async insert(key, value) {
      const suffix = digest(key);
      const body = JSON.stringify(validate(key, value));
      if (await blocked(suffix)) return false;
      return (
        (await create("v1/acceptance/" + suffix, body)) &&
        !(await blocked(suffix))
      );
    },
    async invalidate(key) {
      await create("v1/blocked/" + digest(key), '{"active":false}');
    },
    async lookup(key) {
      const suffix = digest(key);
      const text = await read("v1/acceptance/" + suffix);
      if (text === null || (await blocked(suffix))) return null;
      try {
        return validate(key, JSON.parse(text));
      } catch {
        throw Error("CLA storage unavailable");
      }
    },
  };
}
