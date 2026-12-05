/**
 * "Mail on this Mac" (owner, 2026-11-29): the login mail read from Apple Mail
 * over Apple Events, so a mailbox needs no password, app registration or grant
 * in agent-nexus — the accounts are the ones already set up in Mail. macOS asks
 * once whether the calling app may control Mail.
 *
 * The script is a constant; only a validated address, a time, the allow-listed
 * sender domains and a Message-ID reach it, each as one argv entry. Mail returns
 * the source of a message only when its sender is on an allow-listed domain and
 * the account's address is among its recipients; everything else stays unread.
 * Removal is Mail's own delete, done only where that account moves deleted mail
 * to its trash (recoverable). Mail is started hidden when it is not running and
 * is never quit.
 */

import { execFile } from "node:child_process";

import { parseMessage } from "./mime.js";
import {
  DEFAULT_INTERVAL_MS,
  DEFAULT_WAIT_MS,
  LOGIN_MAIL_SENDER_DOMAINS,
  MailAuthError,
  pickLoginLink,
  type LoginLink,
  type LoginMailSource,
  type MailMessage,
  type WaitOptions,
  sleepUnless,
} from "../login-mail.js";
import { fetched } from "../provenance.js";

/** 8.1: what this module reads from outside is untrusted (src/provenance.ts). */
export const FETCHED = fetched("Apple Mail: the source of a login mail");

export const MAIL_APP_ID_PREFIX = "mailapp:";
/** Mail fetches new mail on its own schedule; a login asks it to fetch this often. */
const FETCH_EVERY_MS = 15_000;
const CALL_TIMEOUT_MS = 20_000;
const LAUNCH_WAIT_MS = 15_000;
const MAX_SOURCE_BYTES = 4 * 1024 * 1024;
const ADDRESS = /^[^\s@"'<>()\\,;]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const MESSAGE_ID = /^[\x21-\x7e]{1,998}$/;

export const AUTOMATION_FIX = "macOS does not let Agent Nexus use Mail. Allow it in System Settings › Privacy & Security › Automation › Mail, then try again";

const SCRIPT = String.raw`
function run(argv) {
  const Mail = Application("Mail");
  const op = argv[0];
  const lower = (s) => String(s || "").trim().toLowerCase();
  const addrOf = (s) => lower(Mail.extractAddressFrom(String(s || "")));
  const boxes = () => [Mail.inbox, Mail.junkMailbox];
  if (op === "accounts") {
    return JSON.stringify(Mail.accounts().map((a) => ({ name: a.name(), enabled: a.enabled(), addresses: a.emailAddresses(), trash: a.moveDeletedMessagesToTrash() })));
  }
  if (op === "check") {
    const want = lower(argv[1]);
    const cut = new Date(Number(argv[2]));
    const domains = argv[4].split(",");
    if (argv[3] === "1") Mail.checkForNewMail();
    const out = [];
    for (const b of boxes()) {
      for (const m of b.messages.whose({ dateReceived: { _greaterThan: cut } })()) {
        const from = addrOf(m.sender());
        const at = from.lastIndexOf("@");
        if (at <= 0 || domains.indexOf(from.slice(at + 1)) < 0) continue;
        const to = m.toRecipients().map((r) => lower(r.address())).concat(m.ccRecipients().map((r) => lower(r.address())));
        if (to.indexOf(want) < 0) continue;
        out.push({ id: m.messageId(), from: from, to: to, received: m.dateReceived().toISOString(), source: m.source() });
      }
    }
    return JSON.stringify(out);
  }
  if (op === "remove") {
    // Message-IDs are not indexed: narrow by the time the mail arrived, then compare.
    const at = Number(argv[2]);
    const from = new Date(at - 1000), to = new Date(at + 1000);
    for (const b of boxes()) {
      for (const m of b.messages.whose({ _and: [{ dateReceived: { _greaterThan: from } }, { dateReceived: { _lessThan: to } }] })()) {
        if (m.messageId() !== argv[1]) continue;
        if (!m.mailbox().account().moveDeletedMessagesToTrash()) return JSON.stringify({ removed: false, reason: "erases" });
        Mail.delete(m);
        return JSON.stringify({ removed: true });
      }
    }
    return JSON.stringify({ removed: false, reason: "gone" });
  }
  throw new Error("unknown op");
}
`;

const RUNNING = `Application("Mail").running()`;

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface MailAppDeps {
  /** Runs `osascript` with these arguments. */
  run?: (args: string[], timeoutMs: number) => Promise<RunResult>;
  /** Starts Mail without a window or focus. */
  launch?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const realRun = (args: string[], timeoutMs: number) =>
  new Promise<RunResult>((resolve) => {
    execFile("osascript", args, { timeout: timeoutMs, maxBuffer: 2 * MAX_SOURCE_BYTES }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });

const realLaunch = () =>
  new Promise<void>((resolve) => {
    execFile("open", ["-gj", "-a", "Mail"], () => resolve());
  });

/** -1743: the user (or the missing usage description) refused Apple Events to Mail. */
const refused = (r: RunResult) => /-1743|not authori[sz]ed to send apple events/i.test(r.stderr);

export interface MailAppAccount {
  name: string;
  enabled: boolean;
  addresses: string[];
  /** Mail moves deleted mail of this account to its trash, so a removal stays recoverable. */
  trash: boolean;
}

export class MailApp {
  private readonly run: NonNullable<MailAppDeps["run"]>;
  private readonly launch: NonNullable<MailAppDeps["launch"]>;
  private readonly sleep: NonNullable<MailAppDeps["sleep"]>;

  constructor(d: MailAppDeps = {}) {
    this.run = d.run ?? realRun;
    this.launch = d.launch ?? realLaunch;
    this.sleep = d.sleep ?? realSleep;
  }

  async running(): Promise<boolean> {
    const r = await this.run(["-l", "JavaScript", "-e", RUNNING], CALL_TIMEOUT_MS);
    return r.code === 0 && r.stdout.trim() === "true";
  }

  /** Mail running, started hidden when it was not. Never quits it. */
  async ensureRunning(): Promise<void> {
    if (await this.running()) return;
    await this.launch();
    for (let waited = 0; waited < LAUNCH_WAIT_MS; waited += 500) {
      if (await this.running()) return;
      await this.sleep(500);
    }
    throw new Error("Mail did not start");
  }

  /** One script call: parsed JSON, {@link MailAuthError} when macOS refuses, Error on anything else. */
  private async call(args: string[]): Promise<unknown> {
    await this.ensureRunning();
    const r = await this.run(["-l", "JavaScript", "-e", SCRIPT, ...args], CALL_TIMEOUT_MS);
    if (refused(r)) throw new MailAuthError(AUTOMATION_FIX);
    if (r.code !== 0) throw new Error("Mail did not answer");
    try {
      return JSON.parse(r.stdout) as unknown;
    } catch {
      throw new Error("Mail's answer could not be read");
    }
  }

  async accounts(): Promise<MailAppAccount[]> {
    const raw = await this.call(["accounts"]);
    return (Array.isArray(raw) ? raw : [])
      .map((a) => a as Record<string, unknown>)
      .map((a) => ({
        name: typeof a.name === "string" ? a.name : "",
        enabled: a.enabled === true,
        addresses: Array.isArray(a.addresses) ? a.addresses.filter((x): x is string => typeof x === "string").map((x) => x.toLowerCase()) : [],
        trash: a.trash === true,
      }));
  }

  /** The candidate mails to `address` from an allow-listed domain since `since`, as {@link MailMessage}s. */
  async check(address: string, since: Date, fetch: boolean): Promise<MailMessage[]> {
    const want = address.trim().toLowerCase();
    if (!ADDRESS.test(want)) return [];
    const raw = await this.call(["check", want, String(since.getTime()), fetch ? "1" : "0", LOGIN_MAIL_SENDER_DOMAINS.join(",")]);
    const out: MailMessage[] = [];
    for (const r of Array.isArray(raw) ? raw : []) {
      const m = r as Record<string, unknown>;
      if (typeof m.id !== "string" || !MESSAGE_ID.test(m.id) || typeof m.source !== "string" || m.source.length > MAX_SOURCE_BYTES) continue;
      const to = Array.isArray(m.to) ? m.to.filter((x): x is string => typeof x === "string") : [];
      const received = typeof m.received === "string" ? Date.parse(m.received) : NaN;
      if (!Number.isFinite(received)) continue;
      const parsed = parseMessage(m.source);
      out.push({
        // The arrival time rides along: Mail finds a message by it quickly, by its Message-ID alone it does not.
        id: `${MAIL_APP_ID_PREFIX}${received}:${m.id}`,
        receivedDateTime: new Date(received).toISOString(),
        from: { emailAddress: { address: typeof m.from === "string" ? m.from : null } },
        toRecipients: to.map((a) => ({ emailAddress: { address: a } })),
        body: parsed.body,
        // Mail keeps the receiving server's Authentication-Results in the source (8.3).
        authenticationResults: parsed.authenticationResults,
        provenance: "untrusted",
      });
    }
    return out;
  }

  /** Mail's own delete of exactly that message, only where the account keeps deleted mail in its trash. */
  async remove(id: string): Promise<void> {
    const m = /^mailapp:(\d{1,15}):(.+)$/s.exec(id);
    if (!m || !MESSAGE_ID.test(m[2]!)) return; // not one of ours: nothing to remove
    const r = (await this.call(["remove", m[2]!, m[1]!])) as { removed?: unknown; reason?: unknown } | null;
    if (r?.removed === true || r?.reason === "gone") return;
    throw new Error("Mail would erase that account's deleted mail instead of keeping it in the trash, so the login mail stays where it is");
  }
}

export class MailAppSource implements LoginMailSource {
  constructor(private readonly mail: MailApp = new MailApp()) {}

  async waitForLink(address: string, since: Date, opts: WaitOptions = {}): Promise<LoginLink | null> {
    const now = opts.now ?? (() => new Date());
    const sleep = opts.sleep ?? ((ms: number) => sleepUnless(ms, opts.signal));
    const interval = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const deadline = now().getTime() + (opts.timeoutMs ?? DEFAULT_WAIT_MS);
    let lastFetch = -Infinity;
    for (;;) {
      if (opts.signal?.aborted) return null;
      const fetch = now().getTime() - lastFetch >= FETCH_EVERY_MS;
      if (fetch) lastFetch = now().getTime();
      try {
        const found = pickLoginLink(await this.mail.check(address, since, fetch), { address, since, now: now(), exclude: opts.exclude });
        if (found) return found;
      } catch (e) {
        if (e instanceof MailAuthError) throw e;
        // Mail busy or slow: keep polling until the deadline
      }
      if (opts.signal?.aborted) return null;
      const left = deadline - now().getTime();
      if (left <= 0) return null;
      await sleep(Math.min(interval, left));
    }
  }

  remove(id: string): Promise<void> {
    return this.mail.remove(id);
  }
}
