import { captureWasm } from "./compiler.mjs";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, delimiter, resolve } from "node:path";

const tools = resolve("target/tools");
const env = { ...process.env };
if (existsSync(join(tools, "cargo/bin/rustup"))) {
  env.RUSTUP_HOME = join(tools, "rustup");
  env.PATH = join(tools, "cargo/bin") + delimiter + env.PATH;
}
const local = join(
  tools,
  "bin",
  process.platform === "win32" ? "wasm-bindgen.exe" : "wasm-bindgen",
);
const cli = existsSync(local) ? local : "wasm-bindgen";
if (
  execFileSync(cli, ["--version"], { env, encoding: "utf8" }).trim() !==
  "wasm-bindgen 0.2.130"
) {
  throw new Error("Install wasm-bindgen-cli 0.2.130 as described in README.md");
}
const options = { env, stdio: "inherit" };
const log = execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "--release",
    "--message-format=json-render-diagnostics",
    "--target-dir",
    "target",
    "--target",
    "wasm32-unknown-unknown",
    "-p",
    "kubecmdr-wasm",
  ],
  {
    env,
    stdio: ["inherit", "pipe", "inherit"],
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  },
);
execFileSync(
  cli,
  [
    "--target",
    "web",
    "--out-dir",
    "crates/wasm/pkg",
    "target/wasm32-unknown-unknown/release/kubecmdr_wasm.wasm",
  ],
  options,
);
captureWasm(log, "target/wasm-evidence.json");
