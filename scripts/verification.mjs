import { packagesFor, validDebian } from "./debian.mjs";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha = (data) => createHash("sha256").update(data).digest("hex");
const grants = read(
  new URL("../policy/repository-grants.json", import.meta.url),
);
const pins = read(new URL("../policy/runtime.json", import.meta.url));

export function checkGrant(grant, approval, vcs, manifest) {
  if (
    !/^[a-f0-9]{40}$/.test(approval.repositoryRevision) ||
    !grant.source.endsWith("/" + approval.repositoryRevision + "/README.md") ||
    vcs.git.sha1 !== approval.repositoryRevision ||
    vcs.git.dirty ||
    vcs.path_in_vcs !== grant.path ||
    sha(manifest) !== approval.originalManifestSHA256 ||
    sha(grant.readme) !== approval.grantSHA256
  )
    throw Error("repository grant mismatch");
}

export function verifyGrants(
  rows,
  approvals,
  home = process.env.CARGO_HOME || join(homedir(), ".cargo"),
) {
  for (const row of rows) {
    const a = approvals?.[row.id];
    if (a?.choiceSource !== "repository-root/README.md") continue;
    try {
      const grant = grants[row.id];
      if (!grant) throw Error("unknown repository grant");
      const name = row.id.slice("pkg:cargo/".length).replace("@", "-");
      const registry = "index.crates.io-1949cf8c6b5b557f";
      const archive = join(home, "registry/cache", registry, name + ".crate");
      const src = join(home, "registry/src", registry, name);
      if (
        sha(readFileSync(archive)) !== a.integrity ||
        row.integrity !== a.integrity
      )
        throw Error("crate checksum mismatch");
      checkGrant(
        grant,
        a,
        read(join(src, ".cargo_vcs_info.json")),
        readFileSync(join(src, "Cargo.toml.orig")),
      );
      row.repositoryVerified = true;
    } catch (e) {
      row.coverage = "unverified repository grant: " + e.message;
    }
  }
}

// The trusted package hashes were compared to the contents of both immutable
// base manifests. Only the server executable may be added above those layers.
export function bindRuntime(rows, approvals, proof) {
  const platform = pins.platforms[proof.architecture];
  if (
    !platform ||
    !platform.manifest ||
    !platform.filteredRoot ||
    proof.filteredRoot !== platform.filteredRoot ||
    proof.index !== pins.index ||
    proof.manifest !== platform.manifest
  )
    throw Error("unexpected runtime image");
  const matches = [];
  const packages = packagesFor(proof.architecture);
  for (const [id, digest] of Object.entries(packages)) {
    const a = approvals?.[id];
    const found = rows.filter((row) => row.id === id);
    if (
      found.length !== 1 ||
      (platform.debian[id] && (!a || !validDebian(found[0], a))) ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      a?.debSHA256 !== digest ||
      a.index !== pins.index ||
      a.manifests?.[proof.architecture] !== platform.manifest
    )
      throw Error("unverified runtime package: " + id);
    matches.push(...found);
  }
  for (const row of matches) {
    row.integrity = packages[row.id];
    row.runtimeVerified = true;
  }
}

export function verifiedArchive(hosted, runtime, dir, execute) {
  if (!runtime?.endsWith("@" + pins.index))
    throw Error("unexpected Dockerfile runtime");
  const image = execute(
    "docker",
    ["image", "inspect", "--format", "{{.Id}}", hosted],
    dir,
  ).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw Error("invalid image ID");
  const archive = join(dir, "hosted.tar");
  execute("docker", ["image", "save", "--output", archive, image], dir);
  const checker = fileURLToPath(
    new URL("./verify_runtime.py", import.meta.url),
  );
  const proof = JSON.parse(
    execute(
      "python3",
      ["-I", "-B", checker, archive, image, join(dir, "server")],
      dir,
    ),
  );
  return { archive, proof };
}
