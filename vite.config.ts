import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import policy from "./policy/dependencies.json";

const developmentOnly = new Set(
  Object.entries(policy.approvals)
    .filter(([id, grant]) => id.startsWith("pkg:npm/") && "scope" in grant && grant.scope === "npm-dev")
    .map(([id]) => decodeURIComponent(id.slice("pkg:npm/".length, id.lastIndexOf("@")))),
);

export default defineConfig(({ mode }) => {
  const target = mode === "web" ? "web" : "desktop";
  return {
    plugins: [
      react(),
      {
        name: "kubecmdr-runtime-scope",
        apply: "build",
        enforce: "pre",
        transform(_code, id) {
          const path = id.replaceAll("\\", "/").split(/[?#]/, 1)[0];
          for (const [, name] of path.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g)) {
            if (developmentOnly.has(name)) this.error("Development-only dependency in application build: " + name);
          }
        },
      },
    ],
    publicDir: false,
    resolve: {
      alias: { "#adapter": fileURLToPath(new URL("./src/" + target + ".ts", import.meta.url)) },
    },
    build: {
      outDir: "dist/" + target,
      target: "safari16",
      // Both hosts restrict images to same-origin URLs.
      assetsInlineLimit: (file) => file.endsWith("port-side.svg") ? false : undefined,
    },
    server: { strictPort: true },
    test: { environment: "jsdom" },
  };
});
