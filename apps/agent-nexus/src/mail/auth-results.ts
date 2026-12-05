/**
 * Sender integrity from the receiving server (road-to-one-harness-under-every-
 * product 8.3, H6). A `From` header is written by whoever sends the mail; the
 * mailbox's own server says in `Authentication-Results` (RFC 8601) whether the
 * mail really came from that domain. A sender counts as verified only when that
 * header carries `dmarc=pass` for the From domain, or `dkim=pass` / `spf=pass`
 * for a domain aligned with it (RFC 7489 relaxed alignment). Anything else —
 * no header, a fail, a pass for another domain — leaves the sender untrusted.
 *
 * Only the receiving server's own header is read, and only when that server is
 * known for the mailbox: with its id (Gmail: `mx.google.com`) the topmost
 * header carrying that id; for Exchange Online, which stamps no id, its own
 * topmost header without one. A sender can plant an `Authentication-Results`
 * of its own; a server that keeps incoming headers and adds none would leave
 * that planted one on top, so with no known receiver no header is read at all
 * and every sender stays untrusted, which keeps the login mail on the manual path.
 *
 * Code, no model: a fixed parser, nothing evaluated, nothing fetched.
 */

import type { MailMessage } from "../login-mail.js";
import type { Provenance } from "../provenance.js";

export interface SenderCheck {
  verified: boolean;
  /** Which aligned pass verified it. */
  method?: "dmarc" | "dkim" | "spf";
  /** One line: why verified or not (no mail content, only methods and domains). */
  reason: string;
}

/** Splits on `sep` outside (nested) comments and quoted strings, dropping the comments. Pure. */
function splitOutside(s: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      cur += c;
      if (c === "\\" && i + 1 < s.length) cur += s[++i];
      else if (c === '"') quoted = false;
      continue;
    }
    if (depth > 0) {
      if (c === "\\") i++;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
      continue;
    }
    if (c === "(") {
      depth = 1;
      cur += " ";
    } else if (c === '"') {
      quoted = true;
      cur += c;
    } else if (c === sep) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

interface Result {
  method: string;
  result: string;
  props: Map<string, string>;
}

interface Header {
  authservId: string | null;
  results: Result[];
}

const unquote = (v: string) => (v.startsWith('"') && v.endsWith('"') && v.length >= 2 ? v.slice(1, -1) : v);

function parseResult(part: string): Result | null {
  const tokens = part.split(/\s+/).filter(Boolean);
  const head = /^([A-Za-z0-9-]+)(?:\/\d+)?=([A-Za-z0-9-]+)$/.exec(tokens[0] ?? "");
  if (!head) return null;
  const props = new Map<string, string>();
  for (const t of tokens.slice(1)) {
    const eq = t.indexOf("=");
    if (eq > 0) props.set(t.slice(0, eq).toLowerCase(), unquote(t.slice(eq + 1)).toLowerCase());
  }
  return { method: head[1]!.toLowerCase(), result: head[2]!.toLowerCase(), props };
}

/** One header value. A first part with no `=` is the authserv-id (Exchange Online sends none). Pure. */
export function parseAuthenticationResults(value: string): Header {
  const parts = splitOutside(value, ";");
  let authservId: string | null = null;
  if (parts.length && !parts[0]!.includes("=")) authservId = parts.shift()!.split(/\s+/)[0]!.toLowerCase();
  return { authservId, results: parts.map(parseResult).filter((r): r is Result => r !== null) };
}

/** The receiver "id" of Exchange Online (Microsoft 365, Outlook.com over Graph): its own header carries no authserv-id. */
export const EXCHANGE_ONLINE = "exchange-online";

const domainOf = (s: string | undefined): string => {
  const v = (s ?? "").trim().toLowerCase().replace(/\.$/, "");
  return v.includes("@") ? v.slice(v.lastIndexOf("@") + 1) : v;
};

/**
 * Relaxed alignment without a public-suffix list: the same domain, or one a
 * subdomain of the other, where the shorter has at least two labels (a bare
 * suffix such as `com` aligns with nothing). Strict enough for the fixed sender
 * allow-list this serves. Pure.
 */
export function aligned(a: string, b: string): boolean {
  if (!a || !b) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.split(".").filter(Boolean).length < 2) return false;
  return short === long || long.endsWith(`.${short}`);
}

/**
 * Whether the mail's From is vouched for by the receiving server. `headers`
 * are the message's `Authentication-Results` values in message order (topmost
 * first). `authservId`: the receiving server of the mailbox — its id, or
 * {@link EXCHANGE_ONLINE}; absent, no header is trusted. Pure.
 */
export function senderIntegrity(fromAddress: string | null | undefined, headers: readonly string[] | null | undefined, o: { authservId?: string } = {}): SenderCheck {
  const from = domainOf(fromAddress ?? "");
  if (!from || !fromAddress?.includes("@")) return { verified: false, reason: "the mail names no From address" };
  const parsed = (headers ?? []).map(parseAuthenticationResults);
  if (!parsed.length) return { verified: false, reason: "no Authentication-Results from the receiving server" };
  const want = o.authservId?.trim().toLowerCase();
  if (!want) return { verified: false, reason: "the receiving server of this mailbox is not known, so no Authentication-Results header is trusted" };
  const own = want === EXCHANGE_ONLINE ? (parsed[0]!.authservId === null ? parsed[0] : undefined) : parsed.find((h) => h.authservId === want);
  if (!own) return { verified: false, reason: want === EXCHANGE_ONLINE ? "no Authentication-Results from Exchange Online on top" : `no Authentication-Results from ${want}` };
  const dmarc = own.results.filter((r) => r.method === "dmarc");
  if (dmarc.some((r) => r.result !== "pass")) return { verified: false, reason: `dmarc=${dmarc.find((r) => r.result !== "pass")!.result} for the From domain` };
  if (dmarc.some((r) => r.props.get("header.from") === from)) return { verified: true, method: "dmarc", reason: `dmarc=pass for ${from}` };
  const dkim = own.results.find((r) => r.method === "dkim" && r.result === "pass" && aligned(domainOf(r.props.get("header.d") ?? r.props.get("header.i")), from));
  if (dkim) return { verified: true, method: "dkim", reason: `dkim=pass aligned with ${from}` };
  const spf = own.results.find((r) => r.method === "spf" && r.result === "pass" && aligned(domainOf(r.props.get("smtp.mailfrom")), from));
  if (spf) return { verified: true, method: "spf", reason: `spf=pass aligned with ${from}` };
  return { verified: false, reason: `no aligned dmarc, dkim or spf pass for ${from}` };
}

/** A mail's labels: its content is always untrusted (it was fetched); its sender is verified or untrusted. Pure. */
export function labelMail(m: Pick<MailMessage, "from" | "authenticationResults" | "authserv">): { provenance: Provenance; sender: "verified" | "untrusted"; reason: string } {
  const c = senderIntegrity(m.from?.emailAddress?.address, m.authenticationResults, m.authserv ? { authservId: m.authserv } : {});
  return { provenance: "untrusted", sender: c.verified ? "verified" : "untrusted", reason: c.reason };
}
