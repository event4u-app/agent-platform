import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Tests assert English copy: pin en regardless of the machine's language.
    setupFiles: ["src/i18n/test-setup.ts"],
  },
});
