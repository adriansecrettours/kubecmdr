import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const mac = "aarch64-apple-darwin";
export const targets = new Map([
  [mac, "kubecmdr-desktop"],
  ["x86_64-pc-windows-msvc", "kubecmdr-desktop"],
  ["aarch64-unknown-linux-musl", "kubecmdr-server"],
  ["x86_64-unknown-linux-musl", "kubecmdr-server"],
  ["wasm32-unknown-unknown", "kubecmdr-wasm"],
]);
const holds = new Map(
  Object.entries(
    JSON.parse(
      readFileSync(new URL("../policy/apple-hold.json", import.meta.url)),
    ),
  ),
);
export const macosDistributionHolds = [...holds.keys()];
const appleNames = new Set(
  macosDistributionHolds.map((id) => id.split("/")[1].split("@")[0]),
);
function checkApple(name, target) {
  if (target !== mac && appleNames.has(name.toLowerCase().replaceAll("_", "-")))
    throw Error("Apple dependency on " + target + ": " + name);
}

export function appleFinding(row, verifiedTargets) {
  const pin = holds.get(row.id);
  if (!pin) return undefined;
  if (verifiedTargets?.includes(mac)) return "macOS distribution blocked";
  // A standalone inventory has no distribution targets. A hosted scan always
  // has both the native server and the exact embedded WASM module.
  if (
    !Array.isArray(verifiedTargets) ||
    verifiedTargets.some((t) => !targets.has(t)) ||
    new Set(verifiedTargets).size !== verifiedTargets.length ||
    verifiedTargets.filter((t) => targets.get(t) === "kubecmdr-server")
      .length !== Number(verifiedTargets.includes("wasm32-unknown-unknown"))
  )
    return "incomplete distribution targets";
  if (
    row.integrity !== pin.integrity ||
    row.license !== pin.license ||
    typeof row.notice !== "string" ||
    sha(row.notice) !== pin.noticeSHA256 ||
    typeof row.attribution !== "string" ||
    sha(row.attribution) !== pin.attributionSHA256
  )
    return "unverified Apple inventory";
  return null;
}

export const scopes = new Map([
  ["pkg:cargo/dbus@0.9.12", "lockfile-only"],
  ["pkg:cargo/libdbus-sys@0.2.7", "lockfile-only"],
  ...[
    "cloud-kit",
    "core-data",
    "core-image",
    "core-location",
    "core-text",
    "ui-kit",
    "user-notifications",
  ].map((n) => ["pkg:cargo/objc2-" + n + "@0.3.2", "lockfile-only"]),
  ...["core-graphics", "io-surface"].map((n) => [
    "pkg:cargo/objc2-" + n + "@0.3.2",
    "identifier-only",
  ]),
]);
const names = new Set(
  [...scopes.keys()].map((id) => id.split("/")[1].split("@")[0]),
);
export function restrictedScope(row, a) {
  return (
    scopes.has(row.id) &&
    a.scope === scopes.get(row.id) &&
    row.restrictionVerified === true &&
    typeof row.notice === "string" &&
    typeof row.attribution === "string" &&
    sha(row.notice) === a.fullNoticeSHA256 &&
    sha(row.attribution) === a.creditSHA256 &&
    (row.id.startsWith("pkg:cargo/objc2-")
      ? a.selected === "MIT"
      : a.treatment === "retain-both")
  );
}

export function checkGraph(target, output) {
  const app = targets.get(target);
  const lines = output.trimEnd().split(/\r?\n/);
  const root = lines
    .shift()
    .replace(/ \(.*\)/, "")
    .trim()
    .split(/\s+/);
  if (
    !app ||
    root[0] !== app ||
    !lines.length ||
    root.slice(2).join(" ") !==
      (app === "kubecmdr-desktop" ? "custom-protocol" : "")
  )
    throw Error("unexpected Cargo graph for " + target);
  for (const line of lines) {
    const name = line.split(" ")[0];
    if (names.has(name) || !/^\S+ v\d/.test(line))
      throw Error(
        "restricted or invalid Cargo dependency on " + target + ": " + name,
      );
  }
}

function cargoTree(dir, target, edges) {
  const app = targets.get(target);
  const args = [
    "tree",
    "--manifest-path",
    resolve("Cargo.toml"),
    "--offline",
    "--locked",
    "-p",
    app,
    "--target",
    target,
    "--edges",
    edges,
    "--prefix",
    "none",
    "--format",
    "{p} {f}",
    "--color=never",
  ];
  if (app === "kubecmdr-desktop") args.push("--features", "custom-protocol");
  // Run outside the candidate checkout to avoid its Cargo configuration.
  const output = execFileSync("cargo", args, {
    cwd: dir,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  checkGraph(target, output);
  return output;
}

// Exclude host proc macros here so cross-target checks are reproducible.
// The broader graph and compiler checks above still cover host dependencies.
export function runtimeUnits(dir, target) {
  const output = cargoTree(dir, target, "normal,no-proc-macro");
  return [
    ...new Set(
      output
        .trimEnd()
        .split(/\r?\n/)
        .map((line) => {
          const [name, version, features = ""] = line
            .replace(/ \(\*\)$/, "")
            .replace(/ \(.*\)/, "")
            .trim()
            .split(/\s+/);
          checkApple(name, target);
          return (
            name +
            "@" +
            version.slice(1) +
            " " +
            features.split(",").sort().join(",")
          );
        }),
    ),
  ].sort();
}
export function graphHash(units) {
  // A project version bump by itself does not change the reviewed feature set.
  return sha(
    units.map((u) => u.replace(/^(kubecmdr-[a-z]+)@[^ ]+ /, "$1 ")).join("\n"),
  );
}
export function matchUnits(expected, build) {
  for (const u of build.units) checkApple(u.name, build.target);
  const actual = new Set(
    build.units.map(
      (u) => u.name + "@" + u.version + " " + [...u.features].sort().join(","),
    ),
  );
  for (const unit of expected)
    if (!actual.has(unit))
      throw Error("missing or changed compiler unit: " + unit);
}
export function vendorTree(root, revision) {
  const files = [];
  function walk(prefix) {
    for (const e of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const key = prefix + e.name;
      if (e.isDirectory()) walk(key + "/");
      else if (e.isFile())
        files.push(sha(readFileSync(join(root, key))) + "  " + key);
      else throw Error("unexpected vendor tree entry");
    }
  }
  walk("");
  return sha([revision, ...files.sort()].join("\n"));
}

// Remove this source transition in #100 when installing the Windows pin.
export function reviewGraph(
  target,
  pin,
  digest,
  builds = [],
  hashFile = (path) => sha(readFileSync(resolve(path))),
) {
  if (
    target === "x86_64-pc-windows-msvc" &&
    pin ===
      "f371aa6e2455b7359848b6af9542e29f6ee5d0f675b1ab5aeb2d042d38f8fa85" &&
    digest ===
      "5e32cc5b6a06338ed299f89c26ca213806f4e48b7eb3b6ee07ecf4cab6897508" &&
    !builds.some((build) => build.target === target) &&
    hashFile("Cargo.lock") ===
      "131325280118bc846a93cf5842371a11d74f7b8cdf9456e14af1c1060b3a9157" &&
    hashFile("Cargo.toml") ===
      "95f2fa2c7b1f58ed931cb722036aa405277111a8937cc1adfbc8a2e8c4995b52" &&
    hashFile("crates/local/Cargo.toml") ===
      "600ddeb07c8f6ee13ee97b83e279429bbb4114d477e05989f9f5b83a08f0afa3" &&
    hashFile("crates/server/Cargo.toml") ===
      "56a2e7d72fd5e64353bec45df76d6344ce1eb02c344f1f0a949a740a972dd4ec" &&
    hashFile("policy/runtime-graphs.json") ===
      "7911b05871cdf4bf402009f0d92c56f26ab0e1086e6b022a9daac472d560d95b"
  )
    return;
  if (
    !targets.has(target) ||
    typeof pin !== "string" ||
    !/^[a-f0-9]{64}$/.test(pin) ||
    digest !== pin
  )
    throw Error("unreviewed runtime dependencies or features: " + target);
}

export function verifyRestrictions(
  rows,
  approvals,
  dir,
  builds = [],
  home = process.env.CARGO_HOME || join(homedir(), ".cargo"),
) {
  const graphs = {};
  const pins = JSON.parse(
    readFileSync(new URL("../policy/runtime-graphs.json", import.meta.url)),
  );
  for (const target of targets.keys()) {
    cargoTree(dir, target, "normal,build");
    const units = runtimeUnits(dir, target);
    const digest = graphHash(units);
    reviewGraph(target, pins[target], digest, builds);
    for (const build of builds.filter((b) => b.target === target))
      matchUnits(units, build);
    graphs[target] = digest;
  }
  const registry = "index.crates.io-1949cf8c6b5b557f";
  for (const id of [...scopes.keys(), ...macosDistributionHolds]) {
    const hold = holds.get(id);
    const a = hold ?? approvals[id],
      row = rows.find((r) => r.id === id);
    const name = id.slice("pkg:cargo/".length).replace("@", "-");
    const root = join(home, "registry/src", registry, name);
    const vcs = JSON.parse(readFileSync(join(root, ".cargo_vcs_info.json")));
    if (
      !row ||
      !a ||
      a.scope !== scopes.get(id) ||
      vcs.git.dirty ||
      vcs.git.sha1 !== (hold ? hold.revision : a.repositoryRevision) ||
      sha(
        readFileSync(join(home, "registry/cache", registry, name + ".crate")),
      ) !== a.integrity ||
      row.integrity !== a.integrity
    )
      throw Error("unverified restricted archive: " + id);
    if (id.startsWith("pkg:cargo/libdbus-sys@")) {
      const copying = readFileSync(join(root, "vendor/dbus/COPYING"), "utf8");
      if (
        vendorTree(join(root, "vendor/dbus"), a.vendorRevision) !==
          a.vendorTreeSHA256 ||
        sha(copying) !== a.vendorCopyingSHA256 ||
        !row.notice?.includes(copying.trimEnd())
      )
        throw Error("missing vendor terms: " + id);
    }
  }
  for (const row of rows)
    if (scopes.has(row.id)) row.restrictionVerified = true;
  return graphs;
}

export function checkOccurrences(components, target) {
  if (!targets.has(target)) throw Error("unsupported distribution target");
  for (const c of components) {
    const id = c.purl?.split(/[?#]/)[0];
    const name = id?.split("/").at(-1).split("@")[0];
    const labels = [c.name, name].filter(Boolean);
    for (const label of labels) checkApple(decodeURIComponent(label), target);
    if (labels.some((n) => /^(media-types|libdbus(?:-1.*)?|dbus-1)$/i.test(n)))
      throw Error("forbidden runtime package: " + c.name);
    if (!labels.some((n) => names.has(n))) continue;
    const props = c.properties ?? [];
    const locations = props.filter((p) =>
      /^syft:location:\d+:path$/.test(p.name),
    );
    if (
      target !== mac ||
      scopes.get(id) !== "identifier-only" ||
      c.name !== name ||
      !props.some(
        (p) =>
          p.name === "syft:package:foundBy" &&
          p.value === "cargo-auditable-binary-cataloger",
      ) ||
      locations.length !== 1 ||
      locations[0].value !== "/Contents/MacOS/kubecmdr-desktop"
    )
      throw Error("restricted artifact dependency: " + c.name);
  }
}
export function checkNative(bytes) {
  if (
    /(?:lib)?dbus(?:-1)?\.(?:so|dll|dylib)|dbus_(?:connection|message|bus|server|pending_call)_/i.test(
      bytes.toString("latin1"),
    )
  )
    throw Error("native D-Bus reference");
}

export function desktopPayload(root, target, previewCertificate) {
  const apple = target === mac;
  if (!apple && target !== "x86_64-pc-windows-msvc")
    throw Error("unsupported desktop target");
  const exe = apple
    ? "Contents/MacOS/kubecmdr-desktop"
    : "portable/kubecmdr.exe";
  const expected = new Set(
    apple
      ? [
          exe,
          "Contents/Info.plist",
          "Contents/_CodeSignature/CodeResources",
          "Contents/Resources/icon.icns",
        ]
      : [
          exe,
          exe + ".sha256",
          "installer/kubecmdr-setup.exe",
          "installer/kubecmdr-setup.exe.sha256",
        ],
  );
  const certificates = [
    "portable/kubecmdr-preview.cer",
    "installer/kubecmdr-preview.cer",
  ];
  if (previewCertificate !== undefined) {
    if (apple || !/^[a-f0-9]{64}$/.test(previewCertificate))
      throw Error("Invalid preview certificate checksum");
    for (const file of certificates) expected.add(file);
  }
  const hashes = {};
  function walk(prefix) {
    for (const e of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const key = prefix + e.name;
      if (e.isDirectory()) walk(key + "/");
      else if (e.isFile() && expected.delete(key))
        hashes[key] = sha(readFileSync(join(root, key)));
      else throw Error("unexpected desktop payload: " + key);
    }
  }
  walk("");
  if (expected.size)
    throw Error("missing desktop payload: " + [...expected].join(", "));
  if (
    previewCertificate !== undefined &&
    certificates.some((file) => hashes[file] !== previewCertificate)
  )
    throw Error("Windows preview certificate mismatch");
  const bytes = readFileSync(join(root, exe));
  checkNative(bytes);
  if (apple) {
    const libs = execFileSync("otool", ["-L", resolve(root, exe)], {
      encoding: "utf8",
    })
      .trimEnd()
      .split("\n")
      .slice(1);
    if (
      !libs.length ||
      libs.some((l) => !/^\s+\/(System\/Library|usr\/lib)\//.test(l))
    )
      throw Error("unreviewed native library");
  } else {
    for (const name of [exe, "installer/kubecmdr-setup.exe"]) {
      const sum = readFileSync(join(root, name + ".sha256"), "utf8").trimEnd();
      if (sum.toLowerCase() !== hashes[name] + "  " + name.split("/")[1])
        throw Error("Windows checksum mismatch: " + name);
    }
  }
  return { hashes, sha256: hashes[exe] };
}

if (import.meta.main) {
  if (process.argv[2] !== "--check-macos")
    throw Error("Expected --check-macos");
  if (macosDistributionHolds.length)
    throw Error(
      "macOS distribution blocked pending review: " +
        macosDistributionHolds.join(", "),
    );
}
