// The entry file (docs/contracts/space-items.md § Entry): a `---` header of
// `key: value` lines, then the body. The parser keeps every header line as it
// was read, so a write-back is byte-identical and an edit touches only the
// lines of the keys it changes.

export type Value = string | number | boolean | readonly unknown[];

interface HeaderLine {
  /** The line as read, terminator included. */
  readonly raw: string;
  /** Set on `key: value` lines; blank and `#` lines carry none and are kept as they are. */
  readonly key?: string;
}

export interface ParsedEntry {
  readonly open: string;
  readonly lines: readonly HeaderLine[];
  readonly close: string;
  readonly body: string;
  readonly eol: "\n" | "\r\n";
  readonly fields: Readonly<Record<string, Value>>;
}

export class EntryParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EntryParseError";
  }
}

const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t](.*))?$/;
const NUMBER_LIKE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;

const content = (raw: string): string => raw.replace(/\r?\n$/, "");
const terminator = (raw: string, fallback: string): string => (raw.endsWith("\r\n") ? "\r\n" : raw.endsWith("\n") ? "\n" : fallback);

/** One header value: a JSON string, a JSON array, true/false, or a plain scalar. */
export function parseValue(raw: string): Value {
  const v = raw.trim();
  if (v.startsWith('"')) {
    const s: unknown = JSON.parse(v);
    if (typeof s !== "string") throw new Error("not a JSON string");
    return s;
  }
  if (v.startsWith("[")) {
    const a: unknown = JSON.parse(v);
    if (!Array.isArray(a)) throw new Error("not a JSON array");
    return a;
  }
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}

function plainSafe(v: string): boolean {
  return (
    v !== "" &&
    v === v.trim() &&
    !v.includes(": ") &&
    !v.includes(" #") &&
    !/^["'[{&*!|>%@`#-]/.test(v) &&
    !/^(?:true|false|null|~)$/i.test(v) &&
    !NUMBER_LIKE.test(v) &&
    !/[\u0000-\u001f\u007f]/.test(v)
  );
}

/** The header text of a value: plain when that reads back the same, else JSON. */
export function formatValue(v: Value): string {
  if (typeof v === "boolean" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return `[${v.map((x) => JSON.stringify(x)).join(", ")}]`;
  const s = v as string;
  return plainSafe(s) ? s : JSON.stringify(s);
}

/**
 * Sets `key` as an own field. A plain assignment of `__proto__` would change
 * the object's prototype instead and the key would vanish from the output.
 */
export function ownField(fields: Record<string, Value>, key: string, value: Value): void {
  Object.defineProperty(fields, key, { value, enumerable: true, writable: true, configurable: true });
}

/** Splits into lines that keep their terminators; the last line may have none. */
const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

export function parseEntry(text: string): ParsedEntry {
  const parts = splitLines(text);
  const open = parts[0];
  if (open === undefined || content(open) !== "---" || !open.endsWith("\n")) throw new EntryParseError("header: the file does not start with a --- line");
  const eol = terminator(open, "\n") as "\n" | "\r\n";
  const lines: HeaderLine[] = [];
  const fields: Record<string, Value> = {};
  for (let i = 1; i < parts.length; i++) {
    const raw = parts[i] as string;
    const line = content(raw);
    if (line === "---") {
      return { open, lines, close: raw, body: parts.slice(i + 1).join(""), eol, fields };
    }
    if (line.trim() === "" || line.startsWith("#")) {
      lines.push({ raw });
      continue;
    }
    const m = KEY_LINE.exec(line);
    if (!m) throw new EntryParseError(`header line ${i + 1} is not "key: value"`);
    const key = m[1] as string;
    if (Object.hasOwn(fields, key)) throw new EntryParseError(`header line ${i + 1}: key ${key} appears twice`);
    try {
      ownField(fields, key, parseValue(m[2] ?? ""));
    } catch (e) {
      throw new EntryParseError(`header line ${i + 1}: value of ${key} is not valid (${(e as Error).message})`);
    }
    lines.push({ raw, key });
  }
  throw new EntryParseError("header: no closing --- line");
}

export function serializeEntry(p: ParsedEntry): string {
  return p.open + p.lines.map((l) => l.raw).join("") + p.close + p.body;
}

/** Sets one key: its line is replaced in place, or a new line goes before the closing `---`. */
export function setField(p: ParsedEntry, key: string, value: Value): ParsedEntry {
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key)) throw new EntryParseError(`header: ${JSON.stringify(key)} is no valid key`);
  const text = formatValue(value);
  const at = p.lines.findIndex((l) => l.key === key);
  const lines = [...p.lines];
  if (at >= 0) lines[at] = { raw: `${key}: ${text}${terminator((lines[at] as HeaderLine).raw, p.eol)}`, key };
  else lines.push({ raw: `${key}: ${text}${p.eol}`, key });
  return { ...p, lines, fields: { ...p.fields, [key]: parseValue(text) } };
}

export function unsetField(p: ParsedEntry, key: string): ParsedEntry {
  const fields = { ...p.fields };
  delete fields[key];
  return { ...p, lines: p.lines.filter((l) => l.key !== key), fields };
}

/** Line endings of `body` follow the file's, and a non-empty body ends with one. */
function normalizeBody(body: string, eol: string): string {
  const b = body.replace(/\r?\n/g, eol);
  return b === "" || b.endsWith(eol) ? b : b + eol;
}

export function setBody(p: ParsedEntry, body: string): ParsedEntry {
  const b = normalizeBody(body, p.eol);
  // A closing --- at the very end of the file has no line end; the body starts on the next line.
  const close = b !== "" && !p.close.endsWith("\n") ? p.close + p.eol : p.close;
  return { ...p, close, body: b };
}

/** A new entry file; a body with CRLF makes the whole file CRLF. */
export function newEntryText(fields: readonly (readonly [string, Value])[], body: string): string {
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  return `---${eol}${fields.map(([k, v]) => `${k}: ${formatValue(v)}${eol}`).join("")}---${eol}${normalizeBody(body, eol)}`;
}
