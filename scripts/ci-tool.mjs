// Download only the requested executable from a checksum-pinned upstream release.
// Keep tools out of the source tree, caches and distribution payloads.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";

const wasm = {
  "linux-x64": [
    "x86_64-unknown-linux-musl",
    "9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f",
  ],
  "linux-arm64": [
    "aarch64-unknown-linux-musl",
    "99ffc93ce80081b91632e2b539b782821a8f3439ab0fddc645287462b2f55d3d",
  ],
  "darwin-arm64": [
    "aarch64-apple-darwin",
    "b90ddb9357f584b1af897d58ad77e4cce2b48fc17e2a967bc249a87f72809444",
  ],
  "win32-x64": [
    "x86_64-pc-windows-msvc",
    "844d23f1b56097549b936dd2e0d561fadebc1e8c9e985d5068b6b919654104ad",
  ],
};
const compilerCache = {
  "darwin-arm64": [
    "aarch64-apple-darwin",
    "64d017986906adbec6cadbae46d3c43ede9ce9a330c5a79fc4f00aaa80abecb1",
  ],
  "win32-x64": [
    "x86_64-pc-windows-msvc",
    "70c0123db19dca4599c572908846b974c4e1a24525e34a311ce2c6476504ca22",
  ],
};
export function release(tool, platform) {
  if (tool === "sccache" && Object.hasOwn(compilerCache, platform)) {
    const [target, digest] = compilerCache[platform];
    const base = "sccache-v0.21.0-" + target;
    const exe = platform === "win32-x64" ? "sccache.exe" : "sccache";
    return {
      url:
        "https://github.com/mozilla/sccache/releases/download/v0.21.0/" +
        base +
        ".tar.gz",
      digest,
      member: base + "/" + exe,
      exe,
    };
  }
  if (tool === "wasm-bindgen" && Object.hasOwn(wasm, platform)) {
    const [target, digest] = wasm[platform];
    const base = "wasm-bindgen-0.2.130-" + target;
    const exe = tool + (platform.startsWith("win32-") ? ".exe" : "");
    return {
      url:
        "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/" +
        base +
        ".tar.gz",
      digest,
      member: base + "/" + exe,
      exe,
    };
  }
  if (tool === "cargo-auditable" && platform === "win32-x64")
    return {
      url: "https://github.com/rust-secure-code/cargo-auditable/releases/download/v0.7.8/cargo-auditable-x86_64-pc-windows-msvc.zip",
      digest:
        "c6c104a0f9d9ca84d907eff894a07ac8d21072fd30b243b989849548da46904f",
      member: tool + ".exe",
      exe: tool + ".exe",
    };
  throw Error("Unsupported CI tool or platform");
}
export function verifyDownload(bytes, digest) {
  if (createHash("sha256").update(bytes).digest("hex") !== digest)
    throw Error("CI tool checksum mismatch");
}
// Git Bash tar treats C: as a remote host and cannot read the Windows ZIP.
export function extraction(
  dir,
  member,
  platform = process.platform,
  root = process.env.SystemRoot,
) {
  return {
    command:
      platform === "win32" ? win32.join(root, "System32", "tar.exe") : "tar",
    args: ["-xOf", "archive", member],
    cwd: dir,
  };
}
async function install(tool) {
  const { url, digest, member, exe } = release(
    tool,
    process.platform + "-" + process.arch,
  );
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw Error("Download failed: " + res.status + " " + url);
  const bytes = Buffer.from(await res.arrayBuffer());
  verifyDownload(bytes, digest);
  const dir = mkdtempSync(join(tmpdir(), "kubecmdr-tool-"));
  try {
    const path = join(dir, "archive");
    writeFileSync(path, bytes);
    const { command, args, cwd } = extraction(dir, member);
    const binary = execFileSync(command, args, {
      cwd,
      maxBuffer: 64 * 1024 * 1024,
    });
    const bin = resolve("target/tools/bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, exe), binary, { mode: 0o755 });
    if (process.env.GITHUB_PATH)
      appendFileSync(process.env.GITHUB_PATH, bin + "\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (import.meta.main) await install(process.argv[2]);
