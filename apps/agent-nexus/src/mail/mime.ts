/**
 * A minimal RFC 5322 / RFC 2045 message parser for the login mail: headers,
 * addresses, multipart recursion, base64 / quoted-printable, a few charsets.
 * Pure: no I/O, nothing evaluated. Mail content is untrusted data; this only
 * turns bytes into text for the link selection in `login-mail.ts`.
 */

import type { MailBody } from "../login-mail.js";

export interface ParsedMessage {
  from: string | null;
  to: string[];
  date: Date | null;
  body: MailBody | null;
  /** Every `Authentication-Results` value, in message order (the receiving server's own is topmost). */
  authenticationResults: string[];
}

type Headers = Map<string, string[]>;

/** Guards the recursion against a hostile message nesting multiparts without end. */
const MAX_DEPTH = 8;

/** Bytes are carried as a latin1 ("binary") string so that no byte is lost before the charset is known. */
function toBinary(raw: string | Buffer): string {
  return typeof raw === "string" ? Buffer.from(raw, "utf8").toString("latin1") : raw.toString("latin1");
}

function splitHeadBody(s: string): { head: string; body: string } {
  const m = /\r?\n\r?\n/.exec(s);
  if (!m) return { head: s, body: "" };
  return { head: s.slice(0, m.index), body: s.slice(m.index + m[0].length) };
}

function parseHeaders(head: string): Headers {
  const out: Headers = new Map();
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!/^[!-9;-~]+$/.test(name)) continue;
    const value = line.slice(colon + 1).trim();
    const list = out.get(name);
    if (list) list.push(value);
    else out.set(name, [value]);
  }
  return out;
}

const first = (h: Headers, name: string): string | null => h.get(name)?.[0] ?? null;

interface ContentType {
  type: string;
  params: Map<string, string>;
}

function parseContentType(value: string | null): ContentType {
  const params = new Map<string, string>();
  if (!value) return { type: "text/plain", params };
  const [typePart, ...rest] = splitOutsideQuotes(value, ";");
  for (const p of rest) {
    const eq = p.indexOf("=");
    if (eq <= 0) continue;
    const k = p.slice(0, eq).trim().toLowerCase();
    let v = p.slice(eq + 1).trim();
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\(.)/g, "$1");
    if (k) params.set(k, v);
  }
  const type = (typePart ?? "").trim().toLowerCase();
  return { type: /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(type) ? type : "text/plain", params };
}

/** Split on `sep` outside double quotes, angle brackets and parentheses. */
function splitOutsideQuotes(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = 0;
  let paren = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      cur += c;
      if (c === "\\" && i + 1 < s.length) cur += s[++i];
      else if (c === '"') quoted = false;
      continue;
    }
    if (c === '"') quoted = true;
    else if (c === "<") angle++;
    else if (c === ">" && angle > 0) angle--;
    else if (c === "(") paren++;
    else if (c === ")" && paren > 0) paren--;
    else if (c === sep && angle === 0 && paren === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

const ADDR = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+$/;

/** Addresses of an address-list header (`Name <a@b>`, bare `a@b`, groups), lower-cased. */
export function parseAddressList(value: string | null | undefined): string[] {
  if (!value) return [];
  const out: string[] = [];
  for (let part of splitOutsideQuotes(value, ",")) {
    // A group ("Team: a@b, c@d;") puts its display name before the first address only.
    const groupColon = /^[^"<]*?:(?!\/)/.exec(part);
    if (groupColon && !part.slice(0, groupColon[0].length).includes("@")) part = part.slice(groupColon[0].length);
    part = part.replace(/;\s*$/, "");
    const angle = /<([^<>]*)>/.exec(part);
    const candidate = (angle ? angle[1]! : part.replace(/\([^()]*\)/g, "").replace(/"(?:[^"\\]|\\.)*"/g, "")).trim().toLowerCase();
    if (ADDR.test(candidate)) out.push(candidate);
  }
  return out;
}

function decodeQuotedPrintable(s: string): Buffer {
  const text = s.replace(/[ \t]+(\r?\n)/g, "$1").replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x3d && /^[0-9A-Fa-f]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(c & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeTransfer(body: string, encoding: string | null): Buffer {
  const enc = (encoding ?? "").trim().toLowerCase();
  if (enc === "base64") return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ""), "base64");
  if (enc === "quoted-printable") return decodeQuotedPrintable(body);
  return Buffer.from(body, "latin1");
}

function decodeCharset(bytes: Buffer, charset: string | undefined): string {
  const cs = (charset ?? "utf-8").trim().toLowerCase();
  if (cs === "utf-8" || cs === "utf8") return bytes.toString("utf8");
  if (cs === "iso-8859-1" || cs === "latin1" || cs === "latin-1" || cs === "us-ascii" || cs === "ascii") return bytes.toString("latin1");
  try {
    return new TextDecoder(cs).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

interface Leaf {
  type: string;
  content: string;
}

function collectLeaves(headers: Headers, body: string, depth: number, out: Leaf[]): void {
  const ct = parseContentType(first(headers, "content-type"));
  const disposition = (first(headers, "content-disposition") ?? "").trim().toLowerCase();
  if (ct.type.startsWith("multipart/")) {
    const boundary = ct.params.get("boundary");
    if (!boundary || depth >= MAX_DEPTH) return;
    for (const part of splitMultipart(body, boundary)) {
      const { head, body: partBody } = splitHeadBody(part);
      collectLeaves(parseHeaders(head), partBody, depth + 1, out);
    }
    return;
  }
  if (disposition.startsWith("attachment")) return;
  if (ct.type !== "text/html" && ct.type !== "text/plain") return;
  out.push({ type: ct.type, content: decodeCharset(decodeTransfer(body, first(headers, "content-transfer-encoding")), ct.params.get("charset")) });
}

function splitMultipart(body: string, boundary: string): string[] {
  const parts: string[] = [];
  const delimiter = `--${boundary}`;
  const lines = body.split(/\r?\n/);
  let cur: string[] | null = null;
  for (const line of lines) {
    const trimmed = line.replace(/[ \t]+$/, "");
    if (trimmed === `${delimiter}--`) {
      if (cur) parts.push(cur.join("\r\n"));
      return parts;
    }
    if (trimmed === delimiter) {
      if (cur) parts.push(cur.join("\r\n"));
      cur = [];
      continue;
    }
    cur?.push(line);
  }
  if (cur) parts.push(cur.join("\r\n"));
  return parts;
}

/** Headers and the preferred body (text/html, else text/plain) of one raw message. */
export function parseMessage(raw: string | Buffer): ParsedMessage {
  const { head, body } = splitHeadBody(toBinary(raw));
  const headers = parseHeaders(head);
  const from = parseAddressList(first(headers, "from"))[0] ?? null;
  const to = [...(headers.get("to") ?? []), ...(headers.get("cc") ?? [])].flatMap((v) => parseAddressList(v));
  const dateHeader = first(headers, "date");
  const at = dateHeader ? Date.parse(dateHeader.replace(/\s*\([^()]*\)\s*$/, "")) : NaN;
  const leaves: Leaf[] = [];
  collectLeaves(headers, body, 0, leaves);
  const html = leaves.find((l) => l.type === "text/html");
  const text = leaves.find((l) => l.type === "text/plain");
  const chosen = html ? { contentType: "html", content: html.content } : text ? { contentType: "text", content: text.content } : null;
  return { from, to, date: Number.isFinite(at) ? new Date(at) : null, body: chosen, authenticationResults: [...(headers.get("authentication-results") ?? [])] };
}
