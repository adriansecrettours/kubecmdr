import test from "node:test";
import assert from "node:assert/strict";
import { build } from "vite";

for (const mode of ["web", "desktop"])
  test(
    mode + " build rejects a tool imported directly into the app",
    async () => {
      const id =
        mode === "web"
          ? "/virtual/node_modules/lightningcss/index.js"
          : "/virtual/node_modules/nested/node_modules/@tauri-apps/cli-linux-x64-gnu/index.js?raw";
      await assert.rejects(
        build({
          mode,
          logLevel: "silent",
          plugins: [
            {
              name: "scope-fixture",
              enforce: "pre",
              resolveId(source) {
                if (source === "scope-fixture") return id;
              },
              load(source) {
                if (source === id) return "console.log('tool')";
              },
            },
          ],
          build: { write: false, rolldownOptions: { input: "scope-fixture" } },
        }),
        /Development-only dependency.*(lightningcss|@tauri-apps)/,
      );
    },
  );

for (const mode of ["web", "desktop"])
  test(
    mode + " build rejects the installed stackback test helper",
    async () => {
      await assert.rejects(
        build({
          mode,
          logLevel: "silent",
          build: {
            write: false,
            rolldownOptions: { input: "node_modules/stackback/index.js" },
          },
        }),
        /Development-only dependency.*stackback/,
      );
    },
  );
