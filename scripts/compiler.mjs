import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const targets = {
  desktop: ["aarch64-apple-darwin", "x86_64-pc-windows-msvc"],
  server: ["aarch64-unknown-linux-musl", "x86_64-unknown-linux-musl"],
  wasm: ["wasm32-unknown-unknown"],
};
const restricted = new Set([
  "dbus",
  "libdbus-sys",
  ...[
    "cloud-kit",
    "core-data",
    "core-image",
    "core-location",
    "core-text",
    "ui-kit",
    "user-notifications",
    "core-graphics",
    "io-surface",
  ].map((s) => "objc2-" + s),
]);
function requireEvidence(ok, reason) {
  if (!ok) throw Error("Compiler evidence: " + reason);
}

export function verifyCompiler(evidence, kind, binarySha256) {
  const { target, features, units, lockSHA256, sha256 } = evidence;
  requireEvidence(
    targets[kind]?.includes(target) && evidence.kind === kind,
    "unsupported target",
  );
  requireEvidence(
    sha(readFileSync("Cargo.lock")) === lockSHA256,
    "wrong lockfile",
  );
  requireEvidence(
    /^[a-f0-9]{64}$/.test(sha256) && sha256 === binarySha256,
    "wrong binary",
  );
  requireEvidence(Array.isArray(units) && units.length, "missing artifacts");
  const expected = kind === "desktop" ? ["custom-protocol"] : [];
  requireEvidence(
    JSON.stringify(features) === JSON.stringify(expected),
    "unexpected root features",
  );
  const roots = units.filter(
    (u) =>
      u.name === "kubecmdr-" + kind &&
      u.kind === (kind === "wasm" ? "cdylib" : "bin"),
  );
  requireEvidence(
    roots.length === 1 &&
      JSON.stringify(roots[0].features) === JSON.stringify(features),
    "wrong Cargo root",
  );
  for (const u of units) {
    requireEvidence(
      typeof u.name === "string" &&
        u.name &&
        typeof u.version === "string" &&
        u.version &&
        typeof u.kind === "string" &&
        u.kind &&
        Array.isArray(u.features) &&
        u.features.every((x) => typeof x === "string"),
      "invalid unit",
    );
    requireEvidence(
      !restricted.has(u.name.replaceAll("_", "-")),
      "restricted unit " + u.name,
    );
  }
  const required = {
    desktop: ["tauri", "kubecmdr-core"],
    server: ["kubecmdr-core", "kubecmdr-engine"],
    wasm: ["wasm-bindgen", "kubecmdr-model"],
  };
  for (const name of required[kind])
    requireEvidence(
      units.some((u) => u.name === name && u.kind === "lib"),
      "missing " + name,
    );
}

export function verifyEmbeddedWasm(bytes, server, wasm) {
  verifyCompiler(server, "server", sha(bytes));
  const { offset, size, sha256 } = server.wasm;
  requireEvidence(
    Number.isSafeInteger(offset) &&
      offset >= 0 &&
      Number.isSafeInteger(size) &&
      size > 8 &&
      offset + size <= bytes.length,
    "invalid embedded module range",
  );
  const module = bytes.subarray(offset, offset + size);
  requireEvidence(
    module.readUInt32LE(0) === 0x6d736100 && sha(module) === sha256,
    "embedded module mismatch",
  );
  verifyCompiler(wasm, "wasm", sha256);
}

function parse(log, kind, target) {
  const messages = log
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const end = messages.pop();
  requireEvidence(
    end?.reason === "build-finished" &&
      end.success === true &&
      !messages.some((m) => m.reason === "build-finished"),
    "incomplete build",
  );
  const units = [];
  let product;
  for (const m of messages) {
    if (m.reason !== "compiler-artifact") continue;
    const [name, version] = m.package_id.split("#").at(-1).split("@");
    const unit = {
      name,
      version,
      kind: m.target.kind[0],
      features: m.features,
    };
    units.push(unit);
    if (
      name === "kubecmdr-" + kind &&
      unit.kind === (kind === "wasm" ? "cdylib" : "bin")
    ) {
      requireEvidence(
        m.profile.opt_level === "3" &&
          !m.profile.test &&
          m.package_id.startsWith("path+file:") &&
          m.target.name === (kind === "wasm" ? "kubecmdr_wasm" : name),
        "unexpected output",
      );
      const filename =
        kind === "wasm"
          ? m.filenames.find((n) => n.endsWith(".wasm"))
          : m.executable;
      requireEvidence(
        filename &&
          m.filenames.includes(filename) &&
          filename.replaceAll("\\", "/").includes("/release/"),
        "missing product",
      );
      product = { filename, features: m.features };
    }
  }
  requireEvidence(product, "root artifact missing");
  const { filename, features } = product;
  const bytes = readFileSync(filename);
  const evidence = {
    kind,
    target,
    features,
    units,
    lockSHA256: sha(readFileSync(join(root, "Cargo.lock"))),
    sha256: sha(bytes),
  };
  return { bytes, evidence };
}

function write(file, evidence) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(evidence) + "\n");
}

export function captureWasm(log, out) {
  const { evidence } = parse(log, "wasm", targets.wasm[0]);
  evidence.sha256 = sha(readFileSync("crates/wasm/pkg/kubecmdr_wasm_bg.wasm"));
  verifyCompiler(evidence, "wasm", evidence.sha256);
  write(out, evidence);
}

function captureServer() {
  const target = readFileSync("server-host.txt", "utf8").match(
    /^host: (.+)$/m,
  )[1];
  const { bytes, evidence } = parse(
    readFileSync("server.jsonl", "utf8"),
    "server",
    target,
  );
  const dir = "dist/web/assets";
  const files = readdirSync(dir).filter((name) => name.endsWith(".wasm"));
  requireEvidence(files.length === 1, "expected one WASM module");
  const module = readFileSync(join(dir, files[0]));
  evidence.wasm = {
    offset: bytes.indexOf(module),
    size: module.length,
    sha256: sha(module),
  };
  verifyEmbeddedWasm(
    bytes,
    evidence,
    JSON.parse(readFileSync("target/wasm-evidence.json")),
  );
  write("target/server-evidence.json", evidence);
}

// Tauri renames the executable, patches its bundle marker and signs it.
// Compare the executable code section across packaging, then bind the
// evidence to the entire final binary (including the signature).
function code(bytes, target) {
  if (target === targets.desktop[1]) {
    const pe = bytes.readUInt32LE(60);
    requireEvidence(
      bytes.readUInt32LE(pe) === 0x4550 &&
        bytes.readUInt16LE(pe + 4) === 0x8664,
      "expected x64 PE",
    );
    const start = pe + 24 + bytes.readUInt16LE(pe + 20);
    for (let i = 0; i < bytes.readUInt16LE(pe + 6); i++) {
      const section = start + i * 40;
      if (bytes.toString("ascii", section, section + 6) === ".text\0") {
        const size = bytes.readUInt32LE(section + 16),
          offset = bytes.readUInt32LE(section + 20);
        requireEvidence(
          size && offset + size <= bytes.length,
          "invalid PE code",
        );
        return sha(bytes.subarray(offset, offset + size));
      }
    }
  } else {
    requireEvidence(
      bytes.readUInt32LE(0) === 0xfeedfacf &&
        bytes.readUInt32LE(4) === 0x100000c,
      "expected arm64 Mach-O",
    );
    let pos = 32;
    for (let i = 0; i < bytes.readUInt32LE(16); i++) {
      if (bytes.readUInt32LE(pos) === 0x19) {
        for (let j = 0; j < bytes.readUInt32LE(pos + 64); j++) {
          const s = pos + 72 + j * 80;
          if (bytes.toString("ascii", s, s + 7) === "__text\0") {
            const size = Number(bytes.readBigUInt64LE(s + 40)),
              offset = bytes.readUInt32LE(s + 48);
            requireEvidence(
              size && offset + size <= bytes.length,
              "invalid Mach-O code",
            );
            return sha(bytes.subarray(offset, offset + size));
          }
        }
      }
      pos += bytes.readUInt32LE(pos + 4);
    }
  }
  throw Error("Missing code section");
}

function runner(args) {
  if (args[0] !== "build") {
    execFileSync("cargo", args, { stdio: "inherit" });
    return;
  }
  const target = execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(
    /^host: (.+)$/m,
  )[1];
  const log = execFileSync(
    "cargo",
    [
      "auditable",
      ...args,
      "--features",
      "custom-protocol",
      "--message-format=json-render-diagnostics",
    ],
    {
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
      maxBuffer: 128 * 1024 * 1024,
    },
  );
  const { bytes, evidence } = parse(log, "desktop", target);
  process.chdir(root);
  verifyCompiler(evidence, "desktop", evidence.sha256);
  evidence.code = code(bytes, target);
  write(
    join(
      process.env.CARGO_TARGET_DIR || "target",
      "compiler/desktop-build.json",
    ),
    evidence,
  );
}

function finish(binary) {
  const dir = join(process.env.CARGO_TARGET_DIR || "target", "compiler");
  const evidence = JSON.parse(readFileSync(join(dir, "desktop-build.json")));
  const bytes = readFileSync(binary);
  requireEvidence(
    code(bytes, evidence.target) === evidence.code,
    "packaged program differs from Cargo build",
  );
  evidence.sha256 = sha(bytes);
  verifyCompiler(evidence, "desktop", evidence.sha256);
  write(join(dir, "desktop.json"), evidence);
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === "runner") runner(args);
  else if (mode === "finish") finish(args[0]);
  else if (mode === "server") captureServer();
  else throw Error("Expected runner, finish or server");
}
