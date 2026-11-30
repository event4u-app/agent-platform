// `agent-switch mail …` run in-process against a temp home: what status, remove and the login's mail link
// say and do with mailboxes set up but not signed in, and what `mail add` refuses. No network and no
// keychain entry is written; an absent entry reads as "not signed in" on every platform.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mail-cmd-"));
process.env.AGENT_SWITCH_HOME = path.join(home, ".agent-switch");
process.env.HOME = home;
process.env.USERPROFILE = home;

const { cmdMail, prepareMailLink, sourceFor } = await import("../src/commands/mail.js");
const { readMailConfig, writeMailConfig } = await import("../src/mail/mailboxes.js");
type Mailbox = ReturnType<typeof readMailConfig>["mailboxes"][number];

// Keychain entries are named by mailbox id alone, not by home: ids no real mailbox has, so a remove here can
// never touch a real entry.
const tag = `t${process.pid}${Math.random().toString(36).slice(2, 8)}`;
const ids = { imap: `imap-${tag}`, google: `google-${tag}`, microsoft: `microsoft-${tag}` };

const IMAP: Mailbox = { id: ids.imap, kind: "imap", host: "imap.example.com", port: 993, secure: true, user: "work@example.com", address: "work@example.com", addedAt: "2026-11-29T10:00:00.000Z" };
const GOOGLE: Mailbox = { id: ids.google, kind: "google", clientId: "client.apps.googleusercontent.com", address: "me@example.org", addedAt: "2026-11-29T11:00:00.000Z" };
const MICROSOFT: Mailbox = { id: ids.microsoft, kind: "microsoft", clientId: "00000000-0000-0000-0000-000000000000", tenant: "common", address: null, addedAt: "2026-11-29T12:00:00.000Z" };

async function output(run: () => unknown): Promise<string> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await run();
  } finally {
    console.log = log;
  }
  return lines.join("\n");
}

/** Runs a command that ends in die()/fail(): process.exit throws instead, and what it said is returned. */
async function refused(run: () => unknown): Promise<string> {
  const said: string[] = [];
  const { log, error } = console;
  const exit = process.exit;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  try {
    await assert.rejects(async () => run(), /exit 1/);
  } finally {
    Object.assign(console, { log, error });
    process.exit = exit;
  }
  return said.join("\n");
}

test("mail status names every mailbox with where it reads and whether it is signed in; --json carries no secret", async () => {
  writeMailConfig({ v: 3, mailboxes: [IMAP, GOOGLE, MICROSOFT] });
  const text = await output(() => cmdMail("status", [], {}));
  assert.match(text, new RegExp(`^${ids.imap}: IMAP work@example\\.com@imap\\.example\\.com:993 — work@example\\.com, not signed in$`, "m"));
  assert.match(text, new RegExp(`^${ids.google}: Gmail — me@example\\.org, not signed in$`, "m"));
  assert.match(text, new RegExp(`^${ids.microsoft}: Microsoft 365 / Outlook — \\(address not read yet\\), not signed in$`, "m"));
  assert.match(text, /waits in every mailbox for the login mail/);
  const json = JSON.parse(await output(() => cmdMail(undefined, [], { json: true })));
  assert.deepEqual(
    json.mailboxes.map((m: { id: string; signedIn: boolean }) => `${m.id}:${m.signedIn}`),
    [`${ids.imap}:false`, `${ids.google}:false`, `${ids.microsoft}:false`],
  );
  assert.deepEqual(json.mailboxes[0], { id: ids.imap, kind: "imap", address: "work@example.com", signedIn: false, addedAt: IMAP.addedAt, host: "imap.example.com", port: 993, user: "work@example.com" });
  assert.equal(JSON.stringify(json).includes("password"), false);
});

test("sourceFor: nothing reads a mailbox without a stored sign-in; Mail on this Mac needs none", () => {
  for (const m of [IMAP, GOOGLE, MICROSOFT]) assert.equal(sourceFor(m), null, m.id);
  assert.notEqual(sourceFor({ id: "mail-app", kind: "mail-app", address: null, addedAt: IMAP.addedAt }), null);
});

test("the login's mail link: each reason it stands aside, said only when asked for", async () => {
  writeMailConfig({ v: 3, mailboxes: [] });
  assert.equal(await prepareMailLink("claude", "work", "work@example.com", true), null);
  assert.equal(await output(() => prepareMailLink("claude", "work", "work@example.com", true)), "", "quiet: no mailbox is the usual case");
  assert.match(await output(() => prepareMailLink("claude", "work", "work@example.com")), /No login mailbox is set up/);
  assert.match(await output(() => prepareMailLink("codex", "work", "work@example.com")), /--mail-link is for Claude accounts/);
  writeMailConfig({ v: 3, mailboxes: [IMAP] });
  assert.match(await output(() => prepareMailLink("claude", "work", null)), /names none yet/);
  assert.match(await output(() => prepareMailLink("claude", "work", "work@example.com", true)), /No login mailbox is signed in/, "a set-up mailbox that lost its sign-in is said even when quiet");
  assert.equal(await prepareMailLink("claude", "work", "work@example.com", true), null);
});

test("mail remove takes the mailbox out and leaves the others; an unknown id is refused", async () => {
  writeMailConfig({ v: 3, mailboxes: [IMAP, GOOGLE] });
  const text = await output(() => cmdMail("remove", [ids.imap], {}));
  assert.equal(text, `Removed ${ids.imap} and its keychain entry. Its mail is untouched.`);
  assert.deepEqual(readMailConfig().mailboxes.map((m) => m.id), [ids.google]);
  assert.match(await refused(() => cmdMail("remove", [ids.imap], {})), new RegExp(`No login mailbox ${ids.imap}`));
  assert.match(await refused(() => cmdMail("remove", ["../x"], {})), /usage: agent-switch mail status/);
});

test("mail add and an unknown subcommand are refused with what to do, never half-saved", async () => {
  writeMailConfig({ v: 3, mailboxes: [] });
  assert.match(await refused(() => cmdMail("frobnicate", [], {})), /usage: agent-switch mail status/);
  const preset = await refused(() => cmdMail("add", ["imap"], { json: true, preset: "nope", user: "a@example.com" }));
  const said = JSON.parse(preset) as { event: string; message: string };
  assert.equal(said.event, "error");
  if (process.platform === "darwin") assert.match(said.message, /Unknown --preset nope; known: .*gmail/);
  else assert.match(said.message, /macOS-only/);
  if (process.platform === "darwin") {
    assert.match(await refused(() => cmdMail("add", ["imap"], { host: "imap.example.com", port: "993" })), /IMAP needs --user/);
    assert.match(await refused(() => cmdMail("add", ["imap"], { host: "imap.example.com", port: "993", user: "a@example.com" })), /needs the password .* --password-stdin/);
    assert.match(await refused(() => cmdMail("add", ["imap"], { user: "a@example.com" })), /IMAP needs --host and --port/);
    assert.match(await refused(() => cmdMail("add", ["pop3"], {})), /usage: agent-switch mail status/);
  }
  assert.deepEqual(readMailConfig().mailboxes, [], "nothing was saved");
});
