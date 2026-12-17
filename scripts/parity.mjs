import { spawnSync } from "node:child_process";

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
  const result = spawnSync(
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
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  else verifyResults(result.stdout);
}
