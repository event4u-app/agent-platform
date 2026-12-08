export interface TransformOptions {
  separator?: string;
}

export type TransformResult = { ok: true; text: string } | { ok: false; reason: string };

export const TRANSFORMS = [
  { id: "plain", label: "Plain text" },
  { id: "trim", label: "Trim whitespace" },
  { id: "join", label: "Join lines" },
  { id: "split", label: "Split into lines" },
  { id: "upper", label: "UPPER CASE" },
  { id: "lower", label: "lower case" },
  { id: "title", label: "Title Case" },
  { id: "snake", label: "snake_case" },
  { id: "kebab", label: "kebab-case" },
  { id: "camel", label: "camelCase" },
  { id: "json-pretty", label: "JSON, pretty" },
  { id: "json-compact", label: "JSON, compact" },
  { id: "url-clean", label: "Clean URL" },
  { id: "shell-quote", label: "Shell-quote" },
  { id: "path-to-at", label: "Path to @path" },
  { id: "at-to-path", label: "@path to path" },
] as const;

const TRACKING = /^(utm_.*|fbclid|gclid|mc_cid|mc_eid|igshid|ref_src)$/i;

const ok = (text: string): TransformResult => ({ ok: true, text });
const lines = (t: string) => t.split(/\r?\n/);

function words(t: string): string[] {
  return t
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

function json(t: string, indent: number | undefined): TransformResult {
  try {
    return ok(JSON.stringify(JSON.parse(t), null, indent));
  } catch {
    return { ok: false, reason: "not-json" };
  }
}

function urlClean(t: string): TransformResult {
  let u: URL;
  try {
    u = new URL(t.trim());
  } catch {
    return { ok: false, reason: "not-url" };
  }
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return ok(u.toString());
}

export function applyTransform(id: string, text: string, opts: TransformOptions = {}): TransformResult {
  switch (id) {
    // Rich text is dropped at capture, so for a text clip this is the identity; it stays as the explicit "no formatting" choice.
    case "plain":
      return ok(text);
    case "trim":
      return ok(text.trim());
    case "join":
      return ok(lines(text).map((l) => l.trim()).filter(Boolean).join(opts.separator ?? " "));
    case "split":
      return ok(text.split(opts.separator ?? ",").map((p) => p.trim()).filter(Boolean).join("\n"));
    case "upper":
      return ok(text.toUpperCase());
    case "lower":
      return ok(text.toLowerCase());
    case "title":
      return ok(text.toLowerCase().replace(/\p{L}[\p{L}\p{N}']*/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1)));
    case "snake":
      return ok(words(text).join("_"));
    case "kebab":
      return ok(words(text).join("-"));
    case "camel":
      return ok(words(text).map((w, i) => (i === 0 ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(""));
    case "json-pretty":
      return json(text, 2);
    case "json-compact":
      return json(text, undefined);
    case "url-clean":
      return urlClean(text);
    case "shell-quote":
      return ok(`'${text.replace(/'/g, `'\\''`)}'`);
    case "path-to-at": {
      const p = text.trim();
      if (p.startsWith("@")) return ok(p);
      return ok(/\s/.test(p) ? `@"${p}"` : `@${p}`);
    }
    case "at-to-path": {
      const p = text.trim();
      if (!p.startsWith("@")) return ok(p);
      return ok(p.slice(1).replace(/^"(.*)"$/s, "$1"));
    }
    default:
      return { ok: false, reason: "unknown-transform" };
  }
}
