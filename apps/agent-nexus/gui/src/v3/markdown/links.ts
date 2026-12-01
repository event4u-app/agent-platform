/** Link policy for agent markdown (dialect: agents/evidence/markdown-corpus-2026-11.md).
 *  Agent output is untrusted: a destination becomes a link only when it is an
 *  absolute http(s) URL. Opening goes through the shell plugin, whose native
 *  scope (tauri.conf.json `plugins.shell.open`: any http(s) URL, owner
 *  decision 2026-11-05) checks it again; the webview itself never navigates. */

import { open as shellOpen } from "@tauri-apps/plugin-shell";

/** The normalised URL when `href` may become a link, else null. Pure. */
export function safeHref(href: string): string | null {
  // Control characters and whitespace are never part of a destination we accept,
  // even where URL parsing would quietly strip them.
  if (!href || /[\u0000- \u007f-\u009f]/.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname) return null;
  return url.href;
}

export type LinkOutcome = "opened" | "copied" | "refused";

/** "Copy link" in a link's menu: copy its address. */
export async function copyLink(href: string, deps: { copy?: (text: string) => Promise<void> } = {}): Promise<LinkOutcome> {
  const url = safeHref(href);
  if (!url) return "refused";
  const copy = deps.copy ?? ((t: string) => navigator.clipboard.writeText(t));
  try {
    await copy(url);
    return "copied";
  } catch {
    return "refused";
  }
}

/** A click on a link: opens `href` when the native scope allows it; otherwise copies
 *  it, so the click still gives the user the address. Never calls window.open. */
export async function activateLink(
  href: string,
  deps: { open?: (url: string) => Promise<void>; copy?: (text: string) => Promise<void> } = {},
): Promise<LinkOutcome> {
  const url = safeHref(href);
  if (!url) return "refused";
  const open = deps.open ?? ((u: string) => shellOpen(u));
  const copy = deps.copy ?? ((t: string) => navigator.clipboard.writeText(t));
  try {
    await open(url);
    return "opened";
  } catch {
    try {
      await copy(url);
      return "copied";
    } catch {
      return "refused";
    }
  }
}

/** A run of plain text, or a link found in it (`v` is the text as written). */
export type LinkPart = { t: "text"; v: string } | { t: "link"; v: string; href: string };

// An http(s) URL not glued to a word before it; stops at whitespace and at the characters
// that delimit a URL in prose (< > " ` and quotes are never part of one we take).
const BARE_URL = /(?<![\w/:.])https?:\/\/[^\s<>"'`]+/gi;
const TRAILING = /[.,;:!?*_~]$/;

/** The URL with what prose put after it taken off: closing punctuation, and a closing
 *  bracket that has no opening one in the URL (`(see https://a.b/x)`). Pure. */
function trimUrl(raw: string): string {
  let s = raw;
  for (;;) {
    if (TRAILING.test(s)) s = s.slice(0, -1);
    else if (s.endsWith(")") && s.split("(").length < s.split(")").length) s = s.slice(0, -1);
    else if (s.endsWith("]") && s.split("[").length < s.split("]").length) s = s.slice(0, -1);
    else return s;
  }
}

/** Plain text (a message the person wrote) split into text and the bare http(s)
 *  links in it. Joining every part's `v` gives the text back. Pure. */
export function splitLinks(text: string): LinkPart[] {
  const out: LinkPart[] = [];
  let at = 0;
  const push = (v: string) => {
    if (!v) return;
    const last = out[out.length - 1];
    if (last?.t === "text") last.v += v;
    else out.push({ t: "text", v });
  };
  for (const m of text.matchAll(BARE_URL)) {
    const raw = trimUrl(m[0]);
    const href = /^https?:\/\/[^/?#]/i.test(raw) ? safeHref(raw) : null;
    if (!href) continue;
    push(text.slice(at, m.index));
    out.push({ t: "link", v: raw, href });
    at = m.index + raw.length;
  }
  push(text.slice(at));
  return out;
}

/** The first message of a new session that looks into `href`. English, like the
 *  app's other built-in prompts (CONTINUE_TEXT): it is sent to the agent. */
export function investigatePrompt(href: string): string {
  const url = safeHref(href);
  if (!url) throw new Error("not a link that can be investigated");
  return `Investigate this link:\n${url}\n\nFetch and read it, then summarise what it is and what in it is relevant to this project.`;
}
