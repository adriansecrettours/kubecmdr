import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { participants } from "./cla-github.mjs";
import { opening, eligible, requireInvitation } from "./cla-activation.mjs";

const root = "/repos/dadasco/kubecmdr";
function check(ok) {
  if (!ok) throw Error("Source unavailable");
}
export async function preflight(call, number, now = Date.now) {
  check(Number.isSafeInteger(number) && number > 0);
  async function snapshot() {
    const enabled = await call(
      root + "/actions/variables/CLA_COLLECTION_ENABLED",
    );
    check(
      opening(
        enabled.value,
        ...[
          "CLA.md",
          "docs/contributor-privacy.md",
          "docs/cla-activation.md",
        ].map((file) => readFileSync(new URL("../" + file, import.meta.url))),
        now(),
      ),
    );
    const source = await participants(call, number, now(), true);
    const pr = {
      ...source,
      prNumber: number,
      base: "main",
      repoId: 1493706001,
      ready: source.isDraft === false,
    };
    check(
      eligible(pr) &&
        !pr.contributors.has(152498) &&
        !pr.contributors.has(279047136),
    );
    check((await call(root + "/commits/main")).sha === pr.baseSha);
    await requireInvitation(call, pr, now());
    return pr;
  }
  const first = await snapshot();
  check(isDeepStrictEqual(first, await snapshot()));
  return first.contributors.size;
}
if (import.meta.main)
  try {
    const count = await preflight(
      (path, method = "GET", body) =>
        JSON.parse(
          execFileSync(
            "gh",
            [
              "api",
              path,
              "--method",
              method,
              ...(body ? ["--input", "-"] : []),
            ],
            {
              input: JSON.stringify(body),
              stdio: ["pipe", "pipe", "pipe"],
              timeout: 15000,
            },
          ),
        ),
      Number(process.argv[2]),
    );
    console.log(
      "Invitation verified for contributor count",
      count,
      "No acceptance or merge authorized.",
    );
  } catch {
    console.error("Stop. Current invitation or source could not be verified.");
    process.exitCode = 1;
  }
