import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mailboxes-"));
process.env.AGENT_SWITCH_HOME = home;
const { MAIL_APP_ID, mailboxName, newMailboxId, readMailConfig, vaultService, writeMailConfig } = await import("../src/mail/mailboxes.js");
const { MAIL_SETTINGS_FILE } = await import("../src/login-mail.js");
const { prepareMailLink } = await import("../src/commands/mail.js");

const file = (name: string) => path.join(home, name);
const GUID = "11111111-2222-4333-8444-555555555555";

test("version 3 round-trips; Mail on this Mac is one entry under its fixed id; an entry that does not validate is dropped", () => {
  const f = file("v3.json");
  const good = [
    { id: MAIL_APP_ID, kind: "mail-app" as const, address: null, addedAt: "2026-11-29T00:00:00.000Z" },
    { id: "ms-login", kind: "microsoft" as const, clientId: GUID, tenant: "common", address: "a@outlook.com", addedAt: "2026-11-29T00:00:00.000Z" },
    { id: "imap-me", kind: "imap" as const, host: "imap.firemail.de", port: 993, secure: true, user: "me@firemail.de", address: "me@firemail.de", addedAt: "2026-11-29T00:00:00.000Z" },
  ];
  writeMailConfig({ v: 3, mailboxes: good }, f);
  if (process.platform !== "win32") assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(readMailConfig(f).mailboxes, good);
  const raw = JSON.parse(fs.readFileSync(f, "utf8"));
  raw.mailboxes.push(
    { id: "../x", kind: "imap", host: "h.example.com", port: 993, user: "u" },
    { id: "bad-port", kind: "imap", host: "h.example.com", port: 70000, user: "u" },
    { id: "nl-user", kind: "imap", host: "h.example.com", port: 993, user: "a\r\nb" },
    { id: "imap-me", kind: "imap", host: "dup.example.com", port: 993, user: "u" },
    { id: "mail-app", kind: "imap", host: "h.example.com", port: 993, user: "u" },
    { kind: "mail-app" },
  );
  fs.writeFileSync(f, JSON.stringify(raw));
  assert.deepEqual(readMailConfig(f).mailboxes.map((m) => m.id), ["mail-app", "ms-login", "imap-me"]);
  const imap = readMailConfig(f).mailboxes[2]!;
  assert.equal(imap.kind === "imap" ? imap.host : null, "imap.firemail.de", "the first of a duplicated id wins");
  assert.deepEqual(readMailConfig(file("missing.json")).mailboxes, []);
});

test("version 2's list still reads; its address routing is dropped", () => {
  const f = file("v2.json");
  fs.writeFileSync(f, JSON.stringify({ v: 2, mailboxes: [{ id: "imap-me", kind: "imap", host: "imap.gmx.net", port: 993, secure: true, user: "me@gmx.de", address: "me@gmx.de", receivesFor: ["*@example.com"], addedAt: "2026-11-29T00:00:00.000Z" }] }));
  assert.deepEqual(readMailConfig(f).mailboxes, [{ id: "imap-me", kind: "imap", host: "imap.gmx.net", port: 993, secure: true, user: "me@gmx.de", address: "me@gmx.de", addedAt: "2026-11-29T00:00:00.000Z" }]);
  fs.writeFileSync(f, JSON.stringify({ clientId: GUID, tenant: "consumers" }));
  assert.deepEqual(readMailConfig(f).mailboxes, [], "the first version's single Graph mailbox is not carried over");
});

test("ids, keychain services and names", () => {
  assert.equal(newMailboxId("imap", "Matze.Berg@firemail.de", []), "imap-matze-berg");
  assert.equal(newMailboxId("google", "me@gmail.com", ["google-me"]), "google-me-2");
  assert.equal(newMailboxId("microsoft", null, []), "ms-microsoft");
  assert.match(newMailboxId("imap", "a".repeat(80) + "@x.de", []), /^[a-z0-9][a-z0-9-]{0,39}$/);
  assert.equal(vaultService("imap-me"), "agent-switch.login-mail.imap-me");
  assert.equal(mailboxName({ id: MAIL_APP_ID, kind: "mail-app", address: null, addedAt: "" }), "Mail");
  assert.equal(mailboxName({ id: "imap-me", kind: "imap", host: "h", port: 993, secure: true, user: "u", address: "me@gmx.de", addedAt: "" }), "me@gmx.de");
});

test("login: with no mailbox set up, the automatic use says nothing and changes nothing; asked for, it says why", async () => {
  assert.equal(fs.existsSync(MAIL_SETTINGS_FILE), false);
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    assert.equal(await prepareMailLink("claude", "work", "nobody@example.com", true), null);
    assert.equal(await prepareMailLink("codex", "work", "nobody@example.com", true), null);
    assert.deepEqual(lines, []);
    assert.equal(await prepareMailLink("claude", "work", "nobody@example.com"), null);
    assert.match(lines.join("\n"), /No login mailbox is set up/);
  } finally {
    console.log = log;
  }
});

test("login: Mail on this Mac needs nothing stored, so it is always a source; the wait names it", async () => {
  writeMailConfig({ v: 3, mailboxes: [{ id: MAIL_APP_ID, kind: "mail-app", address: null, addedAt: "2026-11-29T00:00:00.000Z" }] });
  try {
    const prepared = await prepareMailLink("claude", "work", "me@example.com", true);
    assert.ok(prepared, "Mail on this Mac is a source without any keychain entry");
  } finally {
    fs.rmSync(MAIL_SETTINGS_FILE, { force: true });
  }
});

test("the one-click apps come from this machine's login-mail-apps.json, never from the code (owner, 2026-11-29)", async () => {
  const { builtinApps, googleApp, microsoftApp } = await import("../src/mail/builtin-apps.js");
  const f = file("apps.json");
  assert.deepEqual(builtinApps(file("no-apps.json")), { microsoft: false, google: false });
  fs.writeFileSync(f, JSON.stringify({ microsoft: { clientId: GUID } }));
  assert.deepEqual(microsoftApp(f), { clientId: GUID, tenant: "common" }, "no tenant: every account kind");
  fs.writeFileSync(f, JSON.stringify({ microsoft: { clientId: GUID, tenant: "contoso.onmicrosoft.com" }, google: { clientId: "123.apps.googleusercontent.com", clientSecret: "S" } }));
  assert.deepEqual(microsoftApp(f), { clientId: GUID, tenant: "contoso.onmicrosoft.com" });
  assert.deepEqual(googleApp(f), { clientId: "123.apps.googleusercontent.com", clientSecret: "S" });
  fs.writeFileSync(f, JSON.stringify({ microsoft: { clientId: "not-a-guid" }, google: { clientId: "123.apps.googleusercontent.com" } }));
  assert.deepEqual(builtinApps(f), { microsoft: false, google: false }, "an entry that does not validate is no app");
});
