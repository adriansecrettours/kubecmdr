import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const check = fileURLToPath(
  new URL("./check-desktop-oauth.mjs", import.meta.url),
);
const installed = {
  client_id: "test.apps.googleusercontent.com",
  client_secret: "sentinel",
};
function run(json) {
  const env = json === undefined ? {} : { KUBECMDR_DESKTOP_OAUTH_JSON: json };
  const result = spawnSync(process.execPath, [check], {
    env,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.doesNotMatch(result.stdout + result.stderr, /sentinel/);
  return result.status;
}
test("accepts a Desktop client", () => {
  assert.equal(run(JSON.stringify({ installed })), 0);
});
test("rejects missing, malformed, web and incomplete clients without logging input", () => {
  for (const json of [
    undefined,
    "sentinel",
    JSON.stringify({ web: installed }),
    JSON.stringify({ installed: { ...installed, client_secret: " " } }),
    JSON.stringify({ installed: { ...installed, client_id: "" } }),
    JSON.stringify({ installed: { ...installed, client_id: 123 } }),
  ])
    assert.equal(run(json), 1);
});
