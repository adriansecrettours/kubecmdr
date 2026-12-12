import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
export default defineConfig(({ mode }) => {
  const target = mode === "web" ? "web" : "desktop";
  return {
    plugins: [react()],
    publicDir: false,
    resolve: {
      alias: { "#adapter": fileURLToPath(new URL("./src/" + target + ".ts", import.meta.url)) },
    },
    build: { outDir: "dist/" + target, target: "safari16" },
    server: { strictPort: true },
    test: { environment: "jsdom" },
  };
});
