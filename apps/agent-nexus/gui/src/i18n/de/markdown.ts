import type { markdown as en } from "../en/markdown.js";

/** German copy — `markdown` namespace (see en/markdown.ts). Informal "du"; every English key, no extras. */
export const markdown: { readonly [K in keyof typeof en]: string } = {
  "markdown.copy": "Code kopieren",
  "markdown.copied": "Kopiert",
  "markdown.details": "Details",
  "markdown.taskDone": "erledigt",
  "markdown.taskOpen": "offen",
};
