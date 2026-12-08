import { inQuietHours, type QuietHours } from "../quiet-hours.js";
import { scanText } from "../vendor/secret-guard/index.js";
import type { VoiceLang } from "../protocol/voice.js";

export type SpeechOutput = "speaker" | "headphones";

export interface SpokenOptions {
  quiet: QuietHours | null;
  now: Date;
  output: SpeechOutput;
  lang?: VoiceLang;
}

const PLACEHOLDER: Record<VoiceLang, Record<"code" | "link" | "path" | "secret", string>> = {
  en: { code: "code omitted", link: "link omitted", path: "path omitted", secret: "secret omitted" },
  de: { code: "Code ausgelassen", link: "Link ausgelassen", path: "Pfad ausgelassen", secret: "Geheimnis ausgelassen" },
};

const MAX_SENTENCE = 240;

// Control characters keep the markers from being mistaken for text that a later pass could touch.
const MARK = "\u0001";
const mark = (kind: string): string => `${MARK}${kind}${MARK}`;

const FENCE = /```[\s\S]*?(?:```|$)/g;
const PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const INLINE_CODE = /`([^`\n]+)`/g;
const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const PATH_RES = [
  /(?<![\w/.])[A-Za-z]:\\[^\s]+/g,
  /(?<![\w/.])~?\/[\w.@-]+(?:\/[\w.@-]+)+\/?/g,
  /(?<![\w/.])\.{1,2}\/[\w./@-]+/g,
  /(?<![\w/.])[\w.@-]+(?:\/[\w.@-]+)+\.\w{1,8}\b/g,
];
const HEX_RUN = /\b[0-9a-fA-F]{16,}\b/g;
const B64_RUN = /[A-Za-z0-9+/_-]{24,}={0,2}/g;

function secretLike(token: string): boolean {
  return /\d/.test(token) || /[+/]/.test(token);
}

function dropSecrets(text: string): string {
  const flagged = new Set(scanText(text).map((f) => f.line));
  if (!flagged.size) return text;
  return text
    .split(/\r\n|\r|\n/)
    .map((line, i) => (flagged.has(i + 1) ? mark("secret") : line))
    .join("\n");
}

function plain(text: string): string {
  return text
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*(\d{1,3})[.)]\s+/gm, "$1: ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(?<![\w])_([^_\n]+)_(?![\w])/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
}

function sentences(line: string): string[] {
  const out: string[] = [];
  for (const part of line.split(/(?<=[.!?…])\s+/)) {
    let rest = part.trim();
    while (rest.length > MAX_SENTENCE) {
      const cut = rest.lastIndexOf(" ", MAX_SENTENCE);
      const at = cut > 40 ? cut : MAX_SENTENCE;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

/**
 * What may be said aloud, one sentence per entry (half duplex: the ear speaks them one by one).
 * Quiet hours say nothing. Code blocks and anything secret-shaped are never spoken in either
 * output; a loudspeaker also drops inline code, links and paths, which headphones may read.
 */
export function spoken(text: string, opts: SpokenOptions): string[] {
  if (inQuietHours(opts.quiet, opts.now)) return [];
  const lang: VoiceLang = opts.lang ?? "en";
  const words = PLACEHOLDER[lang];
  const speaker = opts.output === "speaker";

  let t = text.replace(/\r\n?/g, "\n");
  t = t.replace(PEM, mark("secret")).replace(FENCE, mark("code"));
  t = dropSecrets(t);
  t = t.replace(INLINE_CODE, (_m, inner: string) => (speaker ? mark("code") : inner));
  t = t.replace(HEX_RUN, mark("secret"));
  t = t.replace(B64_RUN, (m) => (secretLike(m) ? mark("secret") : m));
  if (speaker) {
    t = t.replace(URL_RE, mark("link"));
    for (const re of PATH_RES) t = t.replace(re, mark("path"));
  }
  t = plain(t);

  const out: string[] = [];
  for (const line of t.split("\n")) {
    if (!line.trim()) continue;
    for (const raw of sentences(line)) {
      let s = raw.replace(new RegExp(`${MARK}(code|link|path|secret)${MARK}`, "g"), (_m, k: "code" | "link" | "path" | "secret") => words[k]);
      s = s.replace(new RegExp(`(${Object.values(words).join("|")})(?:[ ,]+\\1)+`, "g"), "$1").replace(/\s{2,}/g, " ").trim();
      if (!/[\p{L}\p{N}]/u.test(s)) continue;
      if (scanText(s).length) s = words.secret;
      out.push(s);
    }
  }
  return out;
}
