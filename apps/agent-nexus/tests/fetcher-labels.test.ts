import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { fetched, provenanceOf } from "../src/provenance.js";

/**
 * 8.1: every place Agent Nexus brings outside content in (network, the GitHub
 * CLI, a git remote, Apple Mail) carries a provenance label, and that label is
 * `untrusted`. A new fetcher without one fails here.
 */

// Tests run from dist-test/tests; the sources are two folders up from dist-test.
const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..", "..");
const distSrc = path.resolve(here, "..", "src");

/** What reaches outside content. Each pattern is one way in. */
const FETCH_PATTERNS: readonly RegExp[] = [
  /\bfetch\(\s*(?:[`"']|[A-Z][A-Z_]+\b|url\b)/, // HTTP: fetch(URL…), d.fetch(CONST…)
  /\b(?:tls|net)\.connect\(/, // a socket (IMAP)
  /\b(?:spawnSync|spawn|execFile|execFileSync|run)\(\s*"gh"/, // the GitHub CLI
  /\[\s*(?:"-C",\s*\w+,\s*)?"(?:fetch|ls-remote)",\s*(?:"-|url\b|remote\b|\w+Remote\b)/, // a git remote
  /Application\("Mail"\)/, // Apple Mail over Apple Events
];

/** Files that match a pattern but bring nothing from outside; each says why. */
const NOT_FETCHERS: Record<string, string> = {
  "src/engine/client.ts": "connects to Agent Nexus's own engine socket on this machine",
  "src/engine/server.ts": "connects to Agent Nexus's own engine socket on this machine",
  "src/crowd-proxy.ts": "the crowd run's gate proxy: it forwards the browser's own traffic and keeps only method, host, path, status and timing; no content reaches a session",
  "src/crowd-visit.ts": "names fetch( only in the list of words a visit file may not contain; it reads nothing from outside",
};

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "vendor" || e.name === "node_modules" || e.name === "src-tauri") continue;
      out.push(...sources(p));
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(p);
  }
  return out;
}

const isFetcher = (text: string) => FETCH_PATTERNS.some((re) => re.test(text));
/** A GUI file cannot import the CLI's module; it declares the same shape inline. */
const GUI_LABEL = /export const FETCHED\b[^=]*=\s*\{[^}]*\bprovenance:\s*"untrusted"[^}]*\}/;

function fetchers(): string[] {
  return [...sources(path.join(app, "src")), ...sources(path.join(app, "gui", "src"))]
    .map((f) => path.relative(app, f).split(path.sep).join("/"))
    .filter((rel) => !(rel in NOT_FETCHERS) && isFetcher(fs.readFileSync(path.join(app, rel), "utf8")));
}

test("the scan sees every kind of way in (a planted fetcher is caught)", () => {
  for (const planted of [
    "await fetch(`https://x.example`)",
    "await this.d.fetch(url, {})",
    "d.fetch(TOKEN_URL, {})",
    "tls.connect({ host })",
    'spawnSync("gh", ["api"])',
    'spawnSync("git", ["-C", cwd, "fetch", "--quiet"])',
    'run("git", top, ["ls-remote", url])',
    'const Mail = Application("Mail");',
  ]) assert.ok(isFetcher(planted), planted);
  for (const harmless of ['case "fetch":', '["switch", "fetch", "error"]', "deps.fetch(provider, name)", 'export const MUTED = ["fetch"];', "fetch(provider: ProviderId)"]) assert.ok(!isFetcher(harmless), harmless);
});

test("8.1 verify: every fetcher is labelled, and the label is untrusted", async () => {
  const found = fetchers();
  assert.ok(found.length >= 10, `expected the known fetchers, found ${found.join(", ")}`);
  const unlabelled: string[] = [];
  for (const rel of found) {
    if (rel.startsWith("gui/")) {
      if (!GUI_LABEL.test(fs.readFileSync(path.join(app, rel), "utf8"))) unlabelled.push(rel);
      continue;
    }
    const mod = (await import(pathToFileURL(path.join(distSrc, rel.slice("src/".length).replace(/\.ts$/, ".js"))).href)) as { FETCHED?: { source?: unknown; provenance?: unknown } };
    if (mod.FETCHED?.provenance !== "untrusted" || typeof mod.FETCHED.source !== "string" || !mod.FETCHED.source) unlabelled.push(rel);
  }
  assert.deepEqual(unlabelled, [], `unlabelled fetchers: ${unlabelled.join(", ")}`);
});

test("the exceptions are still what they say (they exist and match a pattern)", () => {
  for (const rel of Object.keys(NOT_FETCHERS)) assert.ok(isFetcher(fs.readFileSync(path.join(app, rel), "utf8")), rel);
});

test("unlabelled is untrusted; only the owner's own typed text is `owner`, and a fetcher can only say untrusted", () => {
  assert.equal(provenanceOf(undefined), "untrusted");
  assert.equal(provenanceOf("plain text"), "untrusted");
  assert.equal(provenanceOf({ text: "hi" }), "untrusted");
  assert.equal(provenanceOf({ provenance: "trusted" }), "untrusted");
  assert.equal(provenanceOf({ provenance: "untrusted" }), "untrusted");
  assert.equal(provenanceOf({ provenance: "owner" }), "owner");
  assert.deepEqual(fetched("GitHub releases"), { source: "GitHub releases", provenance: "untrusted" });
  assert.throws(() => fetched(""), /names its source/);
});

// ---- what the mail readers return carries the label, not only the module ----

const LINK = "https://claude.ai/magic-link#SECRETLINKTOKEN123:b3duZXI=";
const ADDR = "owner@example.com";
const SINCE = new Date("2026-11-29T10:00:00.000Z");
const NOW = new Date("2026-11-29T10:05:00.000Z");
const FROM = "no-reply@mail.anthropic.com";

test("8.1: every mail reader's returned message carries provenance untrusted (Mail.app, Gmail, IMAP, Microsoft Graph)", async () => {
  const { MailApp } = await import("../src/mail/mailapp.js");
  const { gmailToMailMessage } = await import("../src/mail/gmail.js");
  const { ImapMailSource } = await import("../src/mail/imap.js");
  const { GraphMailSource } = await import("../src/login-mail.js");

  // Mail.app: the messages check() returns.
  const source = ["Authentication-Results: mx.example; dmarc=pass header.from=mail.anthropic.com", `From: ${FROM}`, `To: ${ADDR}`, "Content-Type: text/html", "", `<a href="${LINK}">x</a>`].join("\r\n");
  const mail = new MailApp({ run: async (args) => ({ code: 0, stdout: args[3]!.includes(".running()") && !args[3]!.includes("function run") ? "true\n" : JSON.stringify([{ id: "a@b", from: FROM, to: [ADDR], received: "2026-11-29T10:01:00Z", source }]), stderr: "" }), launch: async () => {}, sleep: async () => {} });
  const fromMail = await mail.check(ADDR, SINCE, true);
  assert.equal(fromMail.length, 1);
  assert.ok(fromMail.every((m) => m.provenance === "untrusted"), "Mail.app");

  // Gmail: the converted message.
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
  const g = gmailToMailMessage({ id: "g", internalDate: String(Date.parse("2026-11-29T10:01:00Z")), payload: { mimeType: "text/html", headers: [{ name: "From", value: FROM }, { name: "To", value: ADDR }], body: { data: b64("x") } } });
  assert.equal(g?.provenance, "untrusted", "Gmail");

  // Graph and IMAP hand their messages straight to the selection, which picks only a labelled one:
  // a link coming back means the message carried the label.
  const ms = "spf=pass smtp.mailfrom=mail.anthropic.com; dkim=pass header.d=mail.anthropic.com; dmarc=pass action=none header.from=mail.anthropic.com";
  const graph = async (url: string) => ({
    status: 200,
    ok: true,
    json: async () =>
      /\/me\/messages\/[^?]+\?/.test(url)
        ? { body: { contentType: "html", content: `<a href="${LINK}">x</a>` }, internetMessageHeaders: [{ name: "Authentication-Results", value: ms }] }
        : { value: [{ id: "m1", receivedDateTime: "2026-11-29T10:01:00Z", from: { emailAddress: { address: FROM } }, toRecipients: [{ emailAddress: { address: ADDR } }] }] },
  });
  assert.equal((await new GraphMailSource({ fetch: graph, token: async () => "T" }).waitForLink(ADDR, SINCE, { now: () => NOW, sleep: async () => {}, timeoutMs: 0 }))?.messageId, "m1", "Microsoft Graph");

  const net = await import("node:net");
  const raw = Buffer.from(["Authentication-Results: mx.google.com; dmarc=pass header.from=mail.anthropic.com", `From: ${FROM}`, `To: ${ADDR}`, "Date: Sun, 29 Nov 2026 10:01:00 +0000", "Content-Type: text/html", "", `<a href="${LINK}">x</a>`].join("\r\n"), "latin1");
  const headers = Buffer.from(`From: ${FROM}\r\nTo: ${ADDR}\r\nDate: Sun, 29 Nov 2026 10:01:00 +0000\r\n\r\n`, "latin1");
  const server = net.createServer((sock) => {
    sock.write("* OK ready\r\n");
    let buf = "";
    sock.on("data", (d) => {
      buf += d.toString("latin1");
      let i;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const [tag, ...rest] = line.split(" ");
        const cmd = rest.join(" ").toUpperCase();
        if (cmd.startsWith("CAPABILITY")) sock.write(`* CAPABILITY IMAP4rev1\r\n${tag} OK\r\n`);
        else if (cmd.startsWith("LOGIN")) sock.write(`${tag} OK\r\n`);
        else if (cmd === "SELECT INBOX") sock.write(`* 1 EXISTS\r\n* OK [UIDVALIDITY 7] x\r\n${tag} OK\r\n`);
        else if (cmd.startsWith("UID SEARCH")) sock.write(`* SEARCH 1\r\n${tag} OK\r\n`);
        else if (cmd.includes("HEADER.FIELDS")) {
          sock.write(`* 1 FETCH (UID 1 INTERNALDATE "29-Nov-2026 10:01:00 +0000" BODY[HEADER.FIELDS (FROM TO CC DATE)] {${headers.length}}\r\n`);
          sock.write(headers);
          sock.write(`)\r\n${tag} OK\r\n`);
        } else if (cmd.includes("BODY.PEEK[]")) {
          sock.write(`* 1 FETCH (UID 1 BODY[] {${raw.length}}\r\n`);
          sock.write(raw);
          sock.write(`)\r\n${tag} OK\r\n`);
        } else if (cmd === "LOGOUT") {
          sock.write(`* BYE\r\n${tag} OK\r\n`);
          sock.end();
        } else sock.write(`${tag} BAD\r\n`);
      }
    });
    sock.on("error", () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as import("node:net").AddressInfo).port;
  try {
    const src = new ImapMailSource({ host: "imap.gmail.com", port, secure: false, user: "u", auth: { kind: "password", password: () => "p" } }, { connect: () => net.connect({ host: "127.0.0.1", port }) });
    assert.equal((await src.waitForLink(ADDR, SINCE, { now: () => NOW, sleep: async () => {}, timeoutMs: 0 }))?.messageId, "imap:7:1", "IMAP");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
