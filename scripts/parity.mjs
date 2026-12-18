import { spawn } from "node:child_process";

export function verifyResults(output) {
  const lines = new Set(output.split(/\r?\n/));
  for (const name of [
    "oidc_hosts_desktop",
    "oidc_hosts_two_tabs",
    "oidc_hosts_revocation_closes_live_and_verifying_shells",
    "oidc_hosts_profiles_do_not_share_private_rotations",
  ]) {
    if (!lines.has("test " + name + " ... ok"))
      throw Error("Missing successful native test: " + name);
  }
}

// Keep the package selection stable between regular and ignored tests.
// A narrower selection can change feature resolution and rebuild dependencies.
export function testArgs(mode, privateStore = false) {
  const packages = ["local", "desktop", "server"];
  if (mode === "--windows")
    packages.push("engine", "cluster", "google", "core");
  else if (mode !== undefined && mode !== "--workspace")
    throw Error("Unknown native test suite");
  const selection =
    mode === "--workspace"
      ? ["--workspace"]
      : packages.flatMap((name) => ["-p", "kubecmdr-" + name]);
  const args = ["test", "--locked", "--no-fail-fast", ...selection];
  if (privateStore)
    return [
      ...args,
      "--lib",
      "private_native_round_trip",
      "--",
      "--ignored",
      "--format",
      "pretty",
      "--color",
      "never",
    ];
  if (!mode) args.push("--lib", "--tests");
  return [...args, "--", "--format", "pretty", "--color", "never"];
}

export function verifyPrivateStore(output) {
  if (
    !/^test oidc::private::private_native_round_trip \.\.\. ok\r?$/m.test(
      output,
    )
  )
    throw Error("Missing private store test");
}

if (import.meta.main) {
  const [mode] = process.argv
    .slice(2)
    .filter((arg) => arg !== "--private-store");
  const privateStore = process.argv.includes("--private-store");
  const result = spawn("cargo", testArgs(mode, privateStore), {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const closed = new Promise((resolve, reject) => {
    result.once("error", reject);
    result.once("close", resolve);
  });
  let output = "";
  result.stdout.setEncoding("utf8");
  result.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    output += chunk;
  });
  const status = await closed;
  if (status !== 0) process.exitCode = status ?? 1;
  else if (privateStore) verifyPrivateStore(output);
  else verifyResults(output);
}
