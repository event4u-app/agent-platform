import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { themeTokens } from "@event4u/theme/vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  // themeTokens: the shared token block (packages/theme) in front of src/index.css.
  plugins: [themeTokens(), react()],
  // Tauri expects a fixed dev port and a relative base for the bundled assets.
  clearScreen: false,
  base: "./",
  server: { port: 1430, strictPort: true },
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        tray: fileURLToPath(new URL("./tray.html", import.meta.url)),
      },
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Tests assert English copy: pin en regardless of the machine's language.
    setupFiles: ["src/i18n/test-setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/**/*.d.ts", "src/main.tsx", "src/tray-main.tsx"],
      reporter: ["text-summary"],
    },
  },
});
