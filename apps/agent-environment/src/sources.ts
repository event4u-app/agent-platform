// Reading a project's own files without running anything: Compose files with a
// line number for every node, env templates, package manifests and the
// development-container file. init and doctor read through here.
import * as fs from "node:fs";
import * as path from "node:path";

import { isMap, isScalar, LineCounter, parseDocument } from "yaml";

export interface SourceFile {
  file: string;
  data: any;
  /** 1-based line of the node at `keys`, or the file's first line. */
  line(keys: readonly (string | number)[]): number;
}

export function readYamlSource(file: string): SourceFile | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const lc = new LineCounter();
  // merge: Compose files use YAML 1.1 merge keys (`<<: *defaults`); an explicit key wins over a merged one.
  const doc = parseDocument(text, { lineCounter: lc, uniqueKeys: false, merge: true });
  if (doc.errors.length) return { file, data: null, line: () => 1 };
  return {
    file,
    data: doc.toJS({ maxAliasCount: 1000 }),
    line(keys) {
      // A pair's key carries the position of the line a reader looks for.
      let node: unknown = doc.contents;
      for (let i = 0; i < keys.length; i++) {
        if (!isMap(node)) return 1;
        const pair = node.items.find((p) => isScalar(p.key) && p.key.value === keys[i]);
        if (!pair) return 1;
        if (i === keys.length - 1) return isScalar(pair.key) && pair.key.range ? lc.linePos(pair.key.range[0]).line : 1;
        node = pair.value;
      }
      return 1;
    },
  };
}

/**
 * `${NAME<op>word}` → `${NAME<op>…}` (op `-`, `:-`, `?`, `:?`, `+`, `:+`), nested
 * braces included: a Compose default or error word may be a value, and no
 * output of init or doctor carries one.
 */
export function maskInterpolation(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const m = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+])/.exec(text.slice(i));
    if (!m) {
      out += text[i++];
      continue;
    }
    let depth = 1;
    let j = i + m[0].length;
    for (; j < text.length && depth > 0; j++) {
      if (text[j] === "{" && text[j - 1] === "$") depth++;
      else if (text[j] === "}") depth--;
    }
    out += `\${${m[1]}${m[2]}…}`;
    i = j;
  }
  return out;
}

/** Whether a Compose `ports` entry fixes a host port (a bare container port, or an empty host side, does not). */
export function fixesHostPort(entry: unknown): boolean {
  if (entry && typeof entry === "object") {
    const p = (entry as { published?: unknown }).published;
    return p !== undefined && p !== null && String(p) !== "";
  }
  const s = String(entry).replace(/\/(tcp|udp|sctp)$/i, "");
  // Split on the colons outside `${…}`: [host_ip:]host:container, or a bare container port.
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] as string;
    if (ch === "{" && s[i - 1] === "$") depth++;
    else if (ch === "}" && depth) depth--;
    if (ch === ":" && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  parts.push(cur);
  if (parts.length < 2) return false;
  return (parts[parts.length - 2] as string).trim() !== "";
}

export const COMPOSE_NAMES = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];
export const OVERRIDE_NAMES = ["compose.override.yaml", "compose.override.yml", "docker-compose.override.yaml", "docker-compose.override.yml"];
export const ENV_TEMPLATES = [".env.example", ".env.dist", ".env.template", ".env.sample"];

/** The Compose files Compose itself would read in `dir` (the first base name, then its override). */
export function defaultComposeFiles(dir: string): string[] {
  const base = COMPOSE_NAMES.find((n) => fs.existsSync(path.join(dir, n)));
  if (!base) return [];
  const override = OVERRIDE_NAMES.find((n) => fs.existsSync(path.join(dir, n)));
  return override ? [base, override] : [base];
}

/** Other compose-looking files in `dir` that Compose would not read on its own. */
export function otherComposeFiles(dir: string, taken: readonly string[]): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.filter((n) => /^(docker-)?compose\.[A-Za-z0-9_.-]+\.ya?ml$/.test(n) && !taken.includes(n)).sort();
}

/** JSON with // and /* comments and trailing commas, as development-container files are written. */
export function readJsonc(file: string): any {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inStr) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
    } else out += c;
  }
  try {
    return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
  } catch {
    return null;
  }
}

export interface TemplateLine {
  key: string;
  value: string;
  line: number;
}

export function readTemplate(file: string): TemplateLine[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: TemplateLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(raw);
    if (m) out.push({ key: m[1] as string, value: (m[2] as string).replace(/^["']|["']$/g, ""), line: i + 1 });
  });
  return out;
}

/** `${VAR}` references in a Compose file's text with no default and no error form, by line. */
export function variablesWithoutDefault(file: string): { name: string; line: number }[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out: { name: string; line: number }[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    for (const m of l.matchAll(/(?<!\$)\$\{([A-Za-z_][A-Za-z0-9_]*)(:?[-?+][^}]*)?\}|(?<!\$)\$([A-Za-z_][A-Za-z0-9_]*)/g)) {
      const name = (m[1] ?? m[3]) as string;
      if (m[2] && /^:?-/.test(m[2])) continue;
      out.push({ name, line: i + 1 });
    }
  });
  return out;
}
