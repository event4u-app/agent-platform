// The new `accounts`, `browser list` and `mail status` commands, run in-process
// against a temp home (the e2e tests run them as subprocesses, which coverage
// does not see). HOME is a temp dir too, so no real browser profile list or
// Keychain entry is ever read.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-cmd-io-"));
process.env.AGENT_SWITCH_HOME = path.join(home, ".agent-switch");
process.env.HOME = home;
process.env.USERPROFILE = home;

const { cmdAccounts, printPlan } = await import("../src/commands/accounts.js");
const { cmdBrowserList } = await import("../src/commands/browser.js");
const { cmdMail } = await import("../src/commands/mail.js");
const { builtinApps } = await import("../src/mail/builtin-apps.js");
const { configDir, profileDir } = await import("../src/profiles.js");

function claudeProfile(name: string, stamp: string, pin?: string): void {
  fs.mkdirSync(configDir("claude", name), { recursive: true });
  fs.writeFileSync(path.join(configDir("claude", name), ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: stamp, accountUuid: `uuid-${name}` } }));
  if (pin) fs.writeFileSync(path.join(profileDir("claude", name), "account.json"), JSON.stringify({ accountUuid: null, email: pin, orgUuid: null, pinnedAt: "2026-11-01T00:00:00.000Z", pinnedBy: "sign-in" }));
}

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

claudeProfile("work", "w@example.com", "w@example.com");
claudeProfile("odd", "z@example.com", "o@example.com");

test("accounts check: one line per profile with its verdict; --json carries the same rows", async () => {
  const text = await output(() => cmdAccounts("check", {}));
  assert.match(text, /claude\/odd\s+foreign account, no lease — pinned o@example\.com, the store names z@example\.com/);
  assert.match(text, /claude\/work\s+own — w@example\.com/);
  const json = JSON.parse(await output(() => cmdAccounts("check", { json: true })));
  assert.equal(json.schema, 1);
  assert.deepEqual(json.rows.map((r: { name: string; verdict: string }) => `${r.name}:${r.verdict}`).sort(), ["odd:foreign", "work:own"]);
});

test("accounts repair: a foreign account is a sign-in, never a write; nothing to restore ends there", async () => {
  const text = await output(() => cmdAccounts("repair", {}));
  assert.match(text, /^sign in again: agent-nexus login odd$/m);
  assert.doesNotMatch(text, /restore|Restored/);
});

test("printPlan: restores first, then the sign-ins, each a command to run", async () => {
  const text = await output(() => printPlan({ restores: ["busy"], signInAgain: [{ provider: "codex", name: "new" }] }));
  assert.equal(text, "restore: agent-nexus rebind --restore --profile busy\nsign in again: agent-nexus login --provider codex new");
});

test("browser list: every account's seat, no browser data read outside the temp home", async () => {
  const text = await output(() => cmdBrowserList(false));
  assert.match(text, /^Seats:/);
  assert.match(text, /claude\/work/);
  assert.match(text, /not a security boundary/);
  const json = JSON.parse(await output(() => cmdBrowserList(true)));
  assert.deepEqual(json.seats.map((s: { name: string }) => s.name).sort(), ["odd", "work"]);
  for (const b of json.browsers) assert.deepEqual(b.profiles, [], "no Local State exists in the temp home");
});

test("mail status: off until set up, says how, and touches no keychain or network", async () => {
  const text = await output(() => cmdMail("status", [], {}));
  assert.match(text, /no mailbox set up/);
  assert.doesNotMatch(text, /token|https:\/\/claude\.ai/i);
  const json = JSON.parse(await output(() => cmdMail("status", [], { json: true })));
  assert.deepEqual(json, { mailboxes: [], builtIn: builtinApps(), mailApp: null });
});

const { cmdBrowserUnlink, cmdBrowserNewFolder } = await import("../src/commands/browser.js");
const { readSeatAt, writeSeatAt } = await import("../src/browser-seat.js");

test("browser unlink: an unlinked account is left alone; a linked one drops the link, the native profile untouched", async () => {
  assert.match(await output(() => cmdBrowserUnlink("claude", "odd")), /is not linked to a browser profile; nothing changed/);
  const dir = profileDir("claude", "odd");
  writeSeatAt(dir, { kind: "linked", browser: "chrome", dataDir: path.join(home, "chrome-data"), profileDirectory: "Profile 2", profileName: "Home", profileEmail: "h@example.com", witness: null });
  const text = await output(() => cmdBrowserUnlink("claude", "odd"));
  assert.match(text, /no longer linked to chrome profile "Home" \(left as it was\)/);
  assert.equal(readSeatAt(dir)?.kind ?? null, null);
});

test("browser new-folder --yes: the old own folder goes, a fresh seat with an unknown brand is written", async () => {
  const dir = profileDir("claude", "work");
  fs.mkdirSync(path.join(dir, "browser"), { recursive: true });
  fs.writeFileSync(path.join(dir, "browser", "marker"), "x");
  const text = await output(() => cmdBrowserNewFolder("claude", "work", { yes: true, browser: "chrome" }));
  assert.match(text, /has a new own browser folder; the next open settles its browser \(chrome\)/);
  assert.equal(fs.existsSync(path.join(dir, "browser", "marker")), false);
  const seat = readSeatAt(dir);
  assert.equal(seat?.kind, "own-folder");
  if (seat?.kind === "own-folder") assert.equal(seat.createdBy, null);
});

/** Runs a command that ends in die(): process.exit throws instead, and what it said is returned. */
async function refusedPin(run: () => unknown): Promise<string> {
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

const pinOf = (name: string) => JSON.parse(fs.readFileSync(path.join(profileDir("claude", name), "account.json"), "utf8"));

test("accounts pin: names the profile's own account, leaves its login alone, and the check then reads foreign", async () => {
  claudeProfile("lent", "z@example.com");
  const before = fs.readFileSync(path.join(configDir("claude", "lent"), ".claude.json"), "utf8");
  const text = await output(() => cmdAccounts("pin", {}, ["lent", "own@example.com"]));
  assert.match(text, /claude\/lent is pinned to own@example\.com/);
  assert.equal(pinOf("lent").email, "own@example.com");
  assert.equal(pinOf("lent").origin, "user");
  assert.equal(fs.readFileSync(path.join(configDir("claude", "lent"), ".claude.json"), "utf8"), before);
  assert.match(await output(() => cmdAccounts("check", {})), /claude\/lent\s+foreign account, no lease — pinned own@example\.com, the store names z@example\.com/);
});

test("accounts pin: refuses a bad e-mail, a missing profile, another pinned account and another profile's account", async () => {
  assert.match(await refusedPin(() => cmdAccounts("pin", {}, ["lent", "not-an-email"])), /usage: agent-nexus accounts/);
  assert.match(await refusedPin(() => cmdAccounts("pin", {}, ["ghost", "g@example.com"])), /no profile claude\/ghost/);
  assert.match(await refusedPin(() => cmdAccounts("pin", {}, ["lent", "else@example.com"])), /already pinned to own@example\.com; pass --replace/);
  claudeProfile("fresh", "w@example.com");
  assert.match(await refusedPin(() => cmdAccounts("pin", {}, ["fresh", "w@example.com"])), /already the account of work/);
  await output(() => cmdAccounts("pin", { replace: true }, ["lent", "else@example.com"]));
  assert.equal(pinOf("lent").email, "else@example.com");
});

test("list --json: runsAs names the account a stored login belongs to when it is not the pinned one, and only then", async () => {
  const { cmdList, foreignStamp } = await import("../src/commands/profiles.js");
  claudeProfile("borrowed", "matnex@example.com", "own@example.com");
  claudeProfile("same", "Same@Example.com", "same@example.com");
  claudeProfile("nopin", "x@example.com");
  assert.equal(foreignStamp("claude", "borrowed"), "matnex@example.com");
  assert.equal(foreignStamp("claude", "same"), null, "case does not make another account");
  assert.equal(foreignStamp("claude", "nopin"), null, "no pin, nothing to differ from");
  claudeProfile("leased", "lender@example.com", "own2@example.com");
  fs.writeFileSync(path.join(configDir("claude", "leased"), ".agent-switch-rebind.json"), JSON.stringify({ boundToProfile: "lender", runningOwnStash: "a", targetOrigStash: "b" }));
  assert.equal(foreignStamp("claude", "leased"), null, "a rebind explains it; the window shows the lease");
  const rows = JSON.parse(await output(() => cmdList(undefined, true))) as { name: string; identity: string | null; runsAs?: string }[];
  const row = (n: string) => rows.find((r) => r.name === n)!;
  assert.equal(row("borrowed").identity, "own@example.com");
  assert.equal(row("borrowed").runsAs, "matnex@example.com");
  assert.equal("runsAs" in row("same"), false);
  assert.equal("runsAs" in row("nopin"), false);
});
