import { spawnSync } from "node:child_process";

function run(command) {
  console.log(`\n> ${command}`);
  const [file, ...args] = command.split(" ");
  const result = spawnSync(file, args, { stdio: "inherit" });
  if (result.error) console.error(result.error.message);
  return result.status === 0;
}

export function verify(execute = run) {
  const checks = {};
  function check(name, command, requires = []) {
    if (requires.some((step) => checks[step] !== "pass")) {
      checks[name] = "blocked";
      return;
    }
    checks[name] = execute(command) ? "pass" : "fail";
  }

  check("node", "npm run test:scripts");
  check("formatScripts", "npm run format:check");
  check("docs", "node scripts/docs.mjs");
  check("release", "node scripts/release.mjs --base origin/main");
  check("format", "cargo fmt --all -- --check");
  check("desktop", "npm run build:desktop");
  check("web", "npm run build:web");
  check("workspace", "cargo test --workspace --locked", ["desktop", "web"]);
  check("typescript", "npm run typecheck", ["web"]);
  check("vitest", "npm test -- --run", ["web"]);
  check("bundle", "npm run tauri build -- --bundles app -- --locked", [
    "desktop",
  ]);
  check(
    "signature",
    "codesign --verify --deep --strict target/release/bundle/macos/kubecmdr.app",
    ["bundle"],
  );
  check("server", "cargo build --locked --release -p kubecmdr-server", ["web"]);
  checks.docker = execute("docker version") ? "pass" : "blocked";
  check("image", "docker build -t kubecmdr:test .", ["docker"]);
  check("proxy", "node scripts/check-image.mjs kubecmdr:test", [
    "image",
    "web",
  ]);

  const statuses = Object.values(checks);
  const automated = statuses.includes("fail")
    ? "fail"
    : statuses.includes("blocked")
      ? "blocked"
      : "pass";
  // Interactive and live evidence belongs in the dated acceptance record.
  return { checks, automated, liveGke: "blocked", releaseVerified: false };
}

if (typeof import.meta.main !== "boolean") {
  throw new Error(
    "Verification requires import.meta.main. Use Node 24.2 or newer.",
  );
}

if (import.meta.main) {
  const summary = verify();
  console.log(JSON.stringify(summary, null, 2));
  if (summary.automated !== "pass") process.exitCode = 1;
}
