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

if (import.meta.main) {
  const result = spawn(
    "cargo",
    [
      "test",
      "--locked",
      "--no-fail-fast",
      "-p",
      "kubecmdr-local",
      "-p",
      "kubecmdr-desktop",
      "-p",
      "kubecmdr-server",
      "--lib",
      "--tests",
      "--",
      "--format",
      "pretty",
      "--color",
      "never",
    ],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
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
  else verifyResults(output);
}
