import { createHash } from "node:crypto";
import {
  readFileSync,
  createReadStream,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const pins = JSON.parse(
  readFileSync(new URL("../policy/runtime.json", import.meta.url)),
);
const policy = JSON.parse(
  readFileSync(new URL("../policy/dependencies.json", import.meta.url)),
);

export function checkContents(runtime, files) {
  const platform = pins.platforms[runtime.architecture];
  if (
    !platform ||
    !platform.filteredRoot ||
    runtime.filteredRoot !== platform.filteredRoot ||
    runtime.index !== pins.index ||
    runtime.manifest !== platform.manifest ||
    runtime.archiveSHA256 !== files["image.tar"]
  )
    throw Error("wrong hosted archive");
  const required = [
    "image.tar",
    "runtime.json",
    "report.json",
    "hosted.cdx.json",
    "restricted-graphs.json",
    "hosted-compiler.json",
    "dependencies.cdx.json",
    "THIRD-PARTY-NOTICES.txt",
    "MPL-SOURCES/SHA256SUMS",
    ...[
      "README.txt",
      "files.json",
      "certs.json",
      "rebuild.py",
      "manifest.json",
      "SHA256SUMS",
    ].map((k) => "DEBIAN-SOURCES/" + k),
  ];
  for (const key of required)
    if (!/^[a-f0-9]{64}$/.test(files[key]))
      throw Error("missing release file: " + key);
  for (const id of Object.keys(platform.debian)) {
    const approval = policy.approvals[id],
      name = id.split("/").at(-1).split("@")[0];
    if (
      files["DEBIAN-SOURCES/notices/" + name + ".txt"] !== approval.noticeSHA256
    )
      throw Error("incorrect notice: " + id);
    for (const [key, hash] of Object.entries(approval.sources))
      if (files["DEBIAN-SOURCES/sources/" + key] !== hash)
        throw Error("incorrect source: " + key);
  }
}

async function digest(stream) {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

// Only a successful hosted scan may produce the release manifest. Record its
// fingerprint separately before handing files to the distribution service.
export async function seal(dir, proof) {
  const files = {};
  async function walk(prefix) {
    for (const entry of readdirSync(join(dir, prefix), {
      withFileTypes: true,
    })) {
      const key = prefix + entry.name;
      if (entry.isDirectory()) await walk(key + "/");
      else if (entry.isFile())
        files[key] = await digest(createReadStream(join(dir, key)));
      else throw Error("unexpected release file: " + key);
    }
  }
  await walk("");
  checkContents(proof, files);
  const report = JSON.parse(readFileSync(join(dir, "report.json")));
  if (!Array.isArray(report.errors) || report.errors.length)
    throw Error("blocked hosted scan");
  const data = JSON.stringify({ runtime: proof, files }, null, 2) + "\n";
  writeFileSync(join(dir, "manifest.json"), data, { flag: "wx" });
  return createHash("sha256").update(data).digest("hex");
}

export async function verifyDelivery(base, expected, image, get = fetch) {
  const url = new URL(base);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/") ||
    !/^[a-f0-9]{64}$/.test(expected) ||
    !/^sha256:[a-f0-9]{64}$/.test(image)
  )
    throw Error(
      "provide an HTTPS directory, trusted manifest hash and image ID",
    );
  async function request(key) {
    if (
      !/^[a-z0-9_.+/-]+$/i.test(key) ||
      key.startsWith("/") ||
      key.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw Error("invalid release path");
    const response = await get(new URL(key, url), {
      redirect: "error",
      signal: AbortSignal.timeout(300000),
    });
    if (response.status !== 200 || !response.body)
      throw Error("unavailable release file: " + key);
    return response;
  }
  const data = Buffer.from(
    await (await request("manifest.json")).arrayBuffer(),
  );
  if (createHash("sha256").update(data).digest("hex") !== expected)
    throw Error("untrusted release manifest");
  const { runtime, files } = JSON.parse(data);
  checkContents(runtime, files);
  if (runtime.image !== image || !files["image.tar"])
    throw Error("wrong hosted image");
  for (const [key, hash] of Object.entries(files)) {
    if ((await digest((await request(key)).body)) !== hash)
      throw Error("delivery mismatch: " + key);
  }
}

if (import.meta.main) {
  const {
    values: { url, sha256, image },
  } = parseArgs({
    options: {
      url: { type: "string" },
      sha256: { type: "string" },
      image: { type: "string" },
    },
  });
  await verifyDelivery(url, sha256, image);
  console.log(
    "Verified recipient downloads for " + image + " against " + sha256,
  );
}
