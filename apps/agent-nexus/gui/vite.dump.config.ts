// The runtime dump (scripts/v3-dump): the real app on the user's real CLI output, read-only.
// Its own config, so the normal suite never runs it and src/ stays free of node: builtins.
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "jsdom",
    include: ["scripts/v3-dump/*.test.tsx"],
    setupFiles: ["src/i18n/test-setup.ts"],
    testTimeout: 300_000,
  },
});
