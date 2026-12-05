import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-imap-"));
process.env.AGENT_SWITCH_HOME = home;
const { MailAuthError } = await import("../src/login-mail.js");
const { ImapMailSource, verifyImapLogin, IMAP_PRESETS, imapDate } = await import("../src/mail/imap.js");
const { parseMessage, parseAddressList } = await import("../src/mail/mime.js");
type ImapConfig = import("../src/mail/imap.js").ImapConfig;

const NOW = new Date("2026-11-29T10:05:00.000Z");
const SINCE = new Date("2026-11-29T10:00:00.000Z");
const ADDR = "owner+claude@example.com";
const LINK = "https://claude.ai/magic-link#SECRETLINKTOKEN123:b3duZXI=";

// ---------- a scripted IMAP server ----------

interface FakeMsg {
  uid: number;
  internal: string;
  raw: string;
}

interface FakeOpts {
  user?: string;
  password?: string;
  token?: string;
  caps?: string[];
  uidValidity?: number;
  messages?: FakeMsg[];
  folders?: string[];
}

function headerSection(raw: string): string {
  const head = raw.split(/\r\n\r\n/)[0]!;
  const unfolded = head.split(/\r\n(?![ \t])/);
  const keep = unfolded.filter((l) => /^(from|to|cc|date):/i.test(l));
  return keep.join("\r\n") + "\r\n\r\n";
}

async function fakeServer(o: FakeOpts = {}) {
  const user = o.user ?? ADDR;
  const password = o.password ?? "app-pass";
  const caps = o.caps ?? ["MOVE", "UIDPLUS"];
  const uidValidity = o.uidValidity ?? 42;
  const messages = [...(o.messages ?? [])];
  const folders = o.folders ?? ['(\\HasNoChildren) "/" "INBOX"', '(\\HasNoChildren \\Trash) "/" "Trash"'];
  const seen: string[] = [];
  const moved: { uid: number; to: string; how: string }[] = [];
  const flagged = new Set<number>();

  const server = net.createServer((sock) => {
    let buf = "";
    let authed = false;
    let pendingAuth: string | null = null;
    sock.write("* OK fake IMAP ready\r\n");
    const reply = (s: string) => sock.write(s);
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (pendingAuth) {
          const tag = pendingAuth;
          pendingAuth = null;
          reply(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
          continue;
        }
        seen.push(line);
        const m = /^(\S+) (.*)$/.exec(line);
        if (!m) continue;
        const [, tag, cmd] = m as unknown as [string, string, string];
        const up = cmd.toUpperCase();
        if (up === "CAPABILITY") {
          reply(`* CAPABILITY IMAP4rev1 ${authed ? caps.join(" ") : "AUTH=PLAIN AUTH=XOAUTH2 SASL-IR"}\r\n${tag} OK done\r\n`);
        } else if (up.startsWith("LOGIN ")) {
          const q = /^LOGIN "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)"$/i.exec(cmd);
          const unq = (s: string) => s.replace(/\\(.)/g, "$1");
          if (q && unq(q[1]!) === user && unq(q[2]!) === password) {
            authed = true;
            reply(`${tag} OK logged in\r\n`);
          } else reply(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials for ${q?.[2] ?? "?"}\r\n`);
        } else if (up.startsWith("AUTHENTICATE XOAUTH2 ")) {
          const decoded = Buffer.from(cmd.slice("AUTHENTICATE XOAUTH2 ".length), "base64").toString("utf8");
          if (decoded === `user=${user}\x01auth=Bearer ${o.token}\x01\x01`) {
            authed = true;
            reply(`${tag} OK authenticated\r\n`);
          } else {
            pendingAuth = tag;
            reply(`+ ${Buffer.from('{"status":"400"}').toString("base64")}\r\n`);
          }
        } else if (!authed) {
          if (up === "LOGOUT") {
            reply(`* BYE\r\n${tag} OK bye\r\n`);
            sock.end();
          } else reply(`${tag} BAD not authenticated\r\n`);
        } else if (up === "SELECT INBOX") {
          reply(`* ${messages.length} EXISTS\r\n* OK [UIDVALIDITY ${uidValidity}] UIDs valid\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (up.startsWith("UID SEARCH ")) {
          const dom = /FROM "([^"]+)"/i.exec(cmd)?.[1] ?? "";
          const hits = messages.filter((x) => /^From:.*$/im.exec(x.raw)![0].toLowerCase().includes(dom)).map((x) => x.uid);
          reply(`* SEARCH${hits.map((u) => ` ${u}`).join("")}\r\n${tag} OK search done\r\n`);
        } else if (/^UID FETCH \S+ \(INTERNALDATE BODY\.PEEK\[HEADER\.FIELDS \(FROM TO CC DATE\)\]\)$/i.test(cmd)) {
          const set = cmd.split(" ")[2]!.split(",").map(Number);
          for (const x of messages.filter((y) => set.includes(y.uid))) {
            const h = Buffer.from(headerSection(x.raw), "latin1");
            reply(`* ${x.uid} FETCH (UID ${x.uid} INTERNALDATE "${x.internal}" BODY[HEADER.FIELDS (FROM TO CC DATE)] {${h.length}}\r\n`);
            sock.write(h);
            reply(")\r\n");
          }
          reply(`${tag} OK fetch done\r\n`);
        } else if (/^UID FETCH \d+ BODY\.PEEK\[\]$/i.test(cmd)) {
          const uid = Number(cmd.split(" ")[2]);
          const x = messages.find((y) => y.uid === uid);
          if (x) {
            const b = Buffer.from(x.raw, "latin1");
            reply(`* ${x.uid} FETCH (UID ${x.uid} BODY[] {${b.length}}\r\n`);
            sock.write(b);
            reply(")\r\n");
          }
          reply(`${tag} OK fetch done\r\n`);
        } else if (up === 'LIST "" "*"') {
          reply(folders.map((f) => `* LIST ${f}\r\n`).join("") + `${tag} OK list done\r\n`);
        } else if (up.startsWith("UID MOVE ") && caps.includes("MOVE")) {
          const [, , uid, to] = /^(UID MOVE) (\d+) "(.*)"$/i.exec(cmd)!;
          const idx = messages.findIndex((y) => y.uid === Number(uid));
          if (idx >= 0) messages.splice(idx, 1);
          moved.push({ uid: Number(uid), to: to!, how: "move" });
          reply(`${tag} OK moved\r\n`);
        } else if (up.startsWith("UID COPY ")) {
          const [, uid, to] = /^UID COPY (\d+) "(.*)"$/i.exec(cmd)!;
          moved.push({ uid: Number(uid), to: to!, how: "copy" });
          reply(`${tag} OK copied\r\n`);
        } else if (up.startsWith("UID STORE ")) {
          flagged.add(Number(cmd.split(" ")[2]));
          reply(`${tag} OK stored\r\n`);
        } else if (up.startsWith("UID EXPUNGE ") || up === "EXPUNGE") {
          for (const u of flagged) {
            const idx = messages.findIndex((y) => y.uid === u);
            if (idx >= 0) messages.splice(idx, 1);
          }
          flagged.clear();
          reply(`${tag} OK expunged\r\n`);
        } else if (up === "LOGOUT") {
          reply(`* BYE\r\n${tag} OK bye\r\n`);
          sock.end();
        } else {
          reply(`${tag} BAD unknown command\r\n`);
        }
      }
    });
    sock.on("error", () => undefined);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    seen,
    moved,
    messages,
    close: () => new Promise<void>((r) => server.close(() => r())),
    config: (over: Partial<{ password: string; token: string; user: string }> = {}) =>
      ({
        host: "127.0.0.1",
        port,
        secure: false,
        user: over.user ?? user,
        auth: over.token !== undefined ? { kind: "xoauth2" as const, token: async () => over.token! } : { kind: "password" as const, password: () => over.password ?? password },
      }),
  };
}

function rawMail(o: { from: string; to?: string; date?: string; body?: string; headers?: string; authserv?: string }): string {
  return [
    // The receiving server's verdict on the sender (8.3).
    `Authentication-Results: ${o.authserv ?? "mx.google.com"}; dkim=pass header.d=mail.anthropic.com; dmarc=pass header.from=mail.anthropic.com`,
    `From: ${o.from}`,
    `To: ${o.to ?? `Owner <${ADDR}>`}`,
    `Date: ${o.date ?? "Sun, 29 Nov 2026 10:01:00 +0000"}`,
    "Subject: Secure link to log in to Claude.ai",
    "MIME-Version: 1.0",
    o.headers ?? "Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable",
    "",
    o.body ?? `<p>Click <a href=3D"https://claude.ai/magic-link#SECRETLINKTOKEN123:b3du=\r\nZXI=3D">Sign in</a></p>`,
  ].join("\r\n");
}

const login = (uid: number, over: Partial<{ from: string; to: string; internal: string; body: string; authserv: string }> = {}): FakeMsg => ({
  uid,
  internal: over.internal ?? "29-Nov-2026 10:01:00 +0000",
  raw: rawMail({ from: over.from ?? "Anthropic <no-reply@mail.anthropic.com>", to: over.to, body: over.body, authserv: over.authserv }),
});

/** The fake server reached as Gmail's IMAP host, whose receiving server id is known (mx.google.com). */
const asGmail = (srv: { port: number; config: () => ImapConfig }): [ImapConfig, { connect: () => net.Socket }] => [{ ...srv.config(), host: "imap.gmail.com" }, { connect: () => net.connect({ host: "127.0.0.1", port: srv.port }) }];

const fakeClock = () => {
  let t = NOW.getTime();
  const sleeps: number[] = [];
  return {
    now: () => new Date(t),
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms;
    },
    sleeps,
  };
};

// ---------- the source ----------

test("a login mail from an allow-listed sender to the address yields its link; others' bodies are never fetched", async () => {
  const srv = await fakeServer({
    messages: [
      login(1, { from: "Promo <news@notanthropic.com>", body: `<a href=3D"https://claude.ai/magic-link#EVIL">x</a>` }),
      login(2, { from: "x@mail.anthropic.com.evil.example" }),
      login(3, { to: "someone@example.com" }),
      login(4),
    ],
  });
  try {
    const clock = fakeClock();
    const src = new ImapMailSource(...asGmail(srv));
    const found = await src.waitForLink(ADDR, SINCE, { now: clock.now, sleep: clock.sleep });
    assert.deepEqual(found, { url: LINK, messageId: "imap:42:4" });
    const bodyFetches = srv.seen.filter((c) => /BODY\.PEEK\[\]$/.test(c));
    assert.deepEqual(bodyFetches.map((c) => c.split(" ")[3]), ["4"], "only the candidate's body is requested");
    assert.ok(srv.seen.some((c) => / UID SEARCH SINCE 28-Nov-2026 FROM "anthropic.com"$/.test(c)));
    assert.ok(srv.seen.some((c) => / UID SEARCH SINCE 28-Nov-2026 FROM "mail.anthropic.com"$/.test(c)));
    assert.ok(srv.seen.some((c) => / LOGOUT$/.test(c)));
    assert.deepEqual(clock.sleeps, []);
  } finally {
    await srv.close();
  }
});

test("8.3: a server whose receiving id is not known verifies no sender, so its login mail is not picked automatically", async () => {
  // A server that keeps the sender's own Authentication-Results and adds none: the topmost header is the sender's.
  const srv = await fakeServer({ messages: [login(4, { authserv: "mx.example" })] });
  try {
    const clock = fakeClock();
    assert.equal(await new ImapMailSource(srv.config()).waitForLink(ADDR, SINCE, { now: clock.now, sleep: clock.sleep, timeoutMs: 0 }), null);
  } finally {
    await srv.close();
  }
  // As Gmail, a header carrying another id is not Gmail's.
  const g = await fakeServer({ messages: [login(4, { authserv: "mx.example" })] });
  try {
    const clock = fakeClock();
    assert.equal(await new ImapMailSource(...asGmail(g)).waitForLink(ADDR, SINCE, { now: clock.now, sleep: clock.sleep, timeoutMs: 0 }), null);
  } finally {
    await g.close();
  }
});

test("excluded and too-old messages are skipped without fetching their bodies", async () => {
  const srv = await fakeServer({ messages: [login(5, { internal: "29-Nov-2026 09:59:00 +0000" }), login(6)] });
  try {
    const clock = fakeClock();
    const found = await new ImapMailSource(srv.config()).waitForLink(ADDR, SINCE, { now: clock.now, sleep: clock.sleep, exclude: ["imap:42:6"], timeoutMs: 0 });
    assert.equal(found, null);
    assert.equal(srv.seen.filter((c) => /BODY\.PEEK\[\]$/.test(c)).length, 0);
  } finally {
    await srv.close();
  }
});

test("a wrong password throws MailAuthError without echoing the password", async () => {
  const srv = await fakeServer();
  try {
    const cfg = srv.config({ password: "wrong-secret" });
    await assert.rejects(new ImapMailSource(cfg).waitForLink(ADDR, SINCE, { timeoutMs: 0 }), (e: unknown) => e instanceof MailAuthError && !e.message.includes("wrong-secret"));
    await assert.rejects(verifyImapLogin(cfg), (e: unknown) => e instanceof MailAuthError && !e.message.includes("wrong-secret"));
    assert.equal(srv.seen.filter((c) => /SELECT/.test(c)).length, 0);
  } finally {
    await srv.close();
  }
});

test("credentials with a line break are refused before anything is sent", async () => {
  const srv = await fakeServer();
  try {
    await assert.rejects(verifyImapLogin(srv.config({ password: "a\r\nA1 LOGOUT" })), MailAuthError);
    assert.equal(srv.seen.filter((c) => /LOGIN/.test(c)).length, 0);
  } finally {
    await srv.close();
  }
});

test("verifyImapLogin signs in, selects INBOX and logs out; a refused connection is a plain Error", async () => {
  const srv = await fakeServer();
  try {
    await verifyImapLogin(srv.config());
    assert.ok(srv.seen.some((c) => / SELECT INBOX$/.test(c)));
    assert.ok(srv.seen.some((c) => / LOGOUT$/.test(c)));
  } finally {
    await srv.close();
  }
  await assert.rejects(verifyImapLogin(srv.config()), (e: unknown) => e instanceof Error && !(e instanceof MailAuthError));
});

test("XOAUTH2 sends the SASL initial response; a rejected token is MailAuthError", async () => {
  const srv = await fakeServer({ token: "tok-123" });
  try {
    await verifyImapLogin(srv.config({ token: "tok-123" }));
    await assert.rejects(verifyImapLogin(srv.config({ token: "tok-bad" })), (e: unknown) => e instanceof MailAuthError && !e.message.includes("tok-bad"));
  } finally {
    await srv.close();
  }
});

test("remove moves the message to the \\Trash folder when MOVE is available", async () => {
  const srv = await fakeServer({ messages: [login(7)], folders: ['(\\HasNoChildren) "/" "INBOX"', '(\\HasNoChildren \\Trash) "/" "[Gmail]/Trash"'] });
  try {
    await new ImapMailSource(srv.config()).remove("imap:42:7");
    assert.deepEqual(srv.moved, [{ uid: 7, to: "[Gmail]/Trash", how: "move" }]);
    assert.equal(srv.messages.length, 0);
  } finally {
    await srv.close();
  }
});

test("remove copies, flags and expunges when there is no MOVE", async () => {
  const srv = await fakeServer({ caps: ["UIDPLUS"], messages: [login(8)] });
  try {
    await new ImapMailSource(srv.config()).remove("imap:42:8");
    assert.deepEqual(srv.moved, [{ uid: 8, to: "Trash", how: "copy" }]);
    assert.ok(srv.seen.some((c) => / UID STORE 8 \+FLAGS\.SILENT \(\\Deleted\)$/.test(c)));
    assert.ok(srv.seen.some((c) => / UID EXPUNGE 8$/.test(c)));
    assert.equal(srv.messages.length, 0);
  } finally {
    await srv.close();
  }
});

test("without a trash folder the message is flagged and expunged", async () => {
  const srv = await fakeServer({ caps: [], messages: [login(9)], folders: ['(\\HasNoChildren) "/" "INBOX"'] });
  try {
    await new ImapMailSource(srv.config()).remove("imap:42:9");
    assert.deepEqual(srv.moved, []);
    assert.ok(srv.seen.some((c) => / EXPUNGE$/.test(c) && !/UID EXPUNGE/.test(c)));
    assert.equal(srv.messages.length, 0);
  } finally {
    await srv.close();
  }
});

test("a UIDVALIDITY mismatch on remove is a no-op; a foreign id too", async () => {
  const srv = await fakeServer({ messages: [login(10)] });
  try {
    const src = new ImapMailSource(srv.config());
    await src.remove("imap:41:10");
    await src.remove("AAMkAGraphId=");
    assert.deepEqual(srv.moved, []);
    assert.equal(srv.messages.length, 1);
    assert.equal(srv.seen.filter((c) => /MOVE|COPY|STORE|EXPUNGE/.test(c)).length, 0);
  } finally {
    await srv.close();
  }
});

test("no login mail before the deadline returns null after polling at the interval", async () => {
  const srv = await fakeServer({ messages: [] });
  try {
    const clock = fakeClock();
    const found = await new ImapMailSource(srv.config()).waitForLink(ADDR, SINCE, { now: clock.now, sleep: clock.sleep, timeoutMs: 10_000, intervalMs: 4_000 });
    assert.equal(found, null);
    assert.deepEqual(clock.sleeps, [4_000, 4_000, 2_000]);
    assert.equal(srv.seen.filter((c) => / SELECT INBOX$/.test(c)).length, 4);
  } finally {
    await srv.close();
  }
});

test("an unreachable server keeps polling until the deadline; an aborted wait returns null", async () => {
  const srv = await fakeServer();
  const cfg = srv.config();
  await srv.close();
  const clock = fakeClock();
  assert.equal(await new ImapMailSource(cfg).waitForLink(ADDR, SINCE, { now: clock.now, sleep: clock.sleep, timeoutMs: 6_000, intervalMs: 5_000 }), null);
  assert.deepEqual(clock.sleeps, [5_000, 1_000]);
  const ac = new AbortController();
  ac.abort();
  assert.equal(await new ImapMailSource(cfg).waitForLink(ADDR, SINCE, { signal: ac.signal }), null);
});

test("presets and the SEARCH date format", () => {
  assert.equal(IMAP_PRESETS.gmail.host, "imap.gmail.com");
  for (const p of Object.values(IMAP_PRESETS)) assert.deepEqual([p.port, p.secure], [993, true]);
  assert.equal(imapDate(new Date("2026-03-05T23:00:00Z")), "5-Mar-2026");
});

// ---------- parseMessage ----------

test("multipart/alternative with a base64 html part prefers the html", () => {
  const html = Buffer.from(`<a href="${LINK}">Sign in</a> — grüße`, "utf8").toString("base64").replace(/(.{20})/g, "$1\r\n");
  const raw = [
    "From: Anthropic <no-reply@mail.anthropic.com>",
    `To: ${ADDR}`,
    "Date: Sun, 29 Nov 2026 10:01:00 +0000",
    'Content-Type: multipart/alternative; boundary="b1=_x"',
    "",
    "preamble",
    "--b1=_x",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "plain version",
    "--b1=_x",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    html,
    "--b1=_x--",
    "epilogue",
  ].join("\r\n");
  const p = parseMessage(Buffer.from(raw, "utf8"));
  assert.equal(p.from, "no-reply@mail.anthropic.com");
  assert.deepEqual(p.to, [ADDR]);
  assert.equal(p.date?.toISOString(), "2026-11-29T10:01:00.000Z");
  assert.deepEqual(p.body, { contentType: "html", content: `<a href="${LINK}">Sign in</a> — grüße` });
});

test("nested multipart/mixed falls back to text/plain and skips attachments", () => {
  const raw = [
    "From: a@b.example",
    "Content-Type: multipart/mixed; boundary=outer",
    "",
    "--outer",
    "Content-Type: multipart/alternative; boundary=inner",
    "",
    "--inner",
    "Content-Type: text/plain",
    "",
    "hello",
    "--inner--",
    "--outer",
    "Content-Type: text/html",
    "Content-Disposition: attachment; filename=x.html",
    "",
    "<b>attached</b>",
    "--outer--",
  ].join("\r\n");
  assert.deepEqual(parseMessage(raw).body, { contentType: "text", content: "hello" });
});

test("latin1 quoted-printable plain text decodes", () => {
  const raw = ["From: x@y.example", "Content-Type: text/plain; charset=ISO-8859-1", "Content-Transfer-Encoding: quoted-printable", "", "Gr=FC=DFe, sch=F6n =\r\nund lang=3D1"].join("\r\n");
  assert.deepEqual(parseMessage(raw).body, { contentType: "text", content: "Grüße, schön und lang=1" });
});

test("folded headers and Name <addr> lists", () => {
  const raw = [
    'From: "Anthropic, Inc." <No-Reply@Mail.Anthropic.com>',
    "To: First <one@example.com>,",
    "\tsecond@example.com, \"Third, Q\" <three@example.com>",
    "Cc: (comment) four@example.com, Team: five@example.com, six@example.com;",
    "Date: Sun, 29 Nov 2026",
    " 10:01:00 +0100",
    "",
    "body",
  ].join("\r\n");
  const p = parseMessage(raw);
  assert.equal(p.from, "no-reply@mail.anthropic.com");
  assert.deepEqual(p.to, ["one@example.com", "second@example.com", "three@example.com", "four@example.com", "five@example.com", "six@example.com"]);
  assert.equal(p.date?.toISOString(), "2026-11-29T09:01:00.000Z");
  assert.deepEqual(p.body, { contentType: "text", content: "body" });
  assert.deepEqual(parseAddressList("not an address, <>"), []);
  assert.equal(parseMessage("Subject: none\r\n\r\n").from, null);
});
