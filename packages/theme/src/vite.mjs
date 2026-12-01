// A Vite plugin that puts the generated shadcn token block in front of a GUI's
// stylesheet at build time, so the GUI never carries a copy of the tokens. The
// stylesheet's own rules come after the block and win where they set the same
// variable.
import path from "node:path";
import { renderShadcn } from "./shadcn.mjs";
import { TOKENS_FILE, loadTokens } from "./tokens.mjs";

const clean = (id) => id.split("?")[0].split(path.sep).join("/");

/** @param {{ stylesheet?: string }} [options] the stylesheet, relative to the Vite root (default src/index.css) */
export function themeTokens({ stylesheet = "src/index.css" } = {}) {
  let target = "";
  return {
    name: "event4u-theme-tokens",
    enforce: "pre",
    configResolved(config) {
      target = clean(path.resolve(config.root, stylesheet));
    },
    transform(code, id) {
      // `?raw` and other queried imports read the file as written.
      if (id.includes("?") || clean(id) !== target) return null;
      this.addWatchFile(TOKENS_FILE);
      return { code: `${renderShadcn(loadTokens())}\n${code}`, map: null };
    },
  };
}
