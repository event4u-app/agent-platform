import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { BROWSER_TOOLS, SIGNED_IN_LEG_ALLOWED, mcpConfigJson, toolEntry } from "../src/agent-seat-entry.js";
import {
  hostedBrowserConfig,
  PUBLIC_LEG_SETTING,
  readPublicLeg,
  removeSessionBrowser,
  sessionBrowserArgs,
  sessionBrowserFacts,
  sessionBrowserDir,
  sweepSessionBrowsers,
  writePublicLeg,
} from "../src/agent-seat-session.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-entry-")));
// The entry is built for the platform it is given (darwin/linux here), so its fixed paths are POSIX on every host.
const SESSION_DIR = path.posix.join("/tmp", "asw-entry-fixed", "host", "browser", "s1");
const ACCOUNT_DIR = path.posix.join("/tmp", "asw-entry-fixed", "claude", "work");
const seat = { browser: "chrome", path: "agent-browser" as const, createdBy: "chrome", origins: [{ origin: "https://example.com", mode: "read" as const }], evaluate: false as const, openedByUser: null };

test("the table: every tool is pinned, unverified, and cites the file its flags were read from", () => {
  assert.ok(BROWSER_TOOLS.length >= 2);
  for (const t of BROWSER_TOOLS) {
    assert.match(t.pin, /^\d+\.\d+\.\d+$/, t.id);
    assert.equal(t.verified, false, `${t.id}: no tool has passed spikes 0.3–0.5 (BQ8 open)`);
    assert.ok(t.source.length > 0, t.id);
  }
  assert.equal(SIGNED_IN_LEG_ALLOWED, false);
});

for (const t of BROWSER_TOOLS) {
  test(`${t.id}: the signed-in leg is refused while owner decision BQ2 is open`, () => {
    const r = toolEntry({ tool: t.id, leg: "signed-in", account: "work", seat, sessionDir: SESSION_DIR, platform: "darwin" });
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.equal(r.refusal.code, "signed-in-refused");
    assert.match(r.refusal.message, /owner decision BQ2 is open/);
  });

  test(`${t.id}: the public leg gets a temporary folder inside the session folder, never the account's`, () => {
    const r = toolEntry({ tool: t.id, leg: "public", account: "work", seat, sessionDir: SESSION_DIR, platform: "darwin" });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const e = r.entry;
    assert.equal(e.verified, false);
    assert.equal(e.pin, t.pin);
    assert.equal(e.command, "npx");
    assert.ok(e.args.includes(`${t.pkg}@${t.pin}`), "the version is pinned in the command");
    assert.ok(e.args.includes(path.posix.join(SESSION_DIR, "browser")), "the data folder is the session's own");
    const joined = e.args.join(" ");
    assert.ok(!joined.includes("agent-browser"), "never the agent seat's folder on the public leg");
    assert.ok(!joined.includes(ACCOUNT_DIR), "never the account folder");
    assert.ok(!joined.includes("example.com"), "public = no origin list from the account");
    const cfg = JSON.parse(mcpConfigJson(e));
    assert.deepEqual(Object.keys(cfg), ["mcpServers"]);
    assert.deepEqual(cfg.mcpServers[e.name], { command: e.command, args: e.args });
  });
}

test("chrome-devtools-mcp: page script evaluation off by its own flag; playwright-mcp names the missing flag as a gap", () => {
  const cd = toolEntry({ tool: "chrome-devtools-mcp", leg: "public", account: "work", seat: null, sessionDir: SESSION_DIR, platform: "linux" });
  assert.ok(cd.ok && cd.entry.args.includes("--no-javascript-evaluation"));
  const pw = toolEntry({ tool: "playwright-mcp", leg: "public", account: "work", seat: null, sessionDir: SESSION_DIR, platform: "linux" });
  assert.ok(pw.ok);
  if (!pw.ok) return;
  assert.ok(pw.entry.gaps.some((g) => g.startsWith("evaluate-off")), "no invented flag: the gap is named");
  assert.ok(!pw.entry.args.some((a) => /evaluat/i.test(a)));
});

test("an unknown tool and a relative session folder are refused", () => {
  const u = toolEntry({ tool: "browser-use", leg: "public", account: "work", seat: null, sessionDir: SESSION_DIR, platform: "darwin" });
  assert.ok(!u.ok && u.refusal.code === "unknown-tool");
  const rel = toolEntry({ tool: "playwright-mcp", leg: "public", account: "work", seat: null, sessionDir: "host/browser/s1", platform: "darwin" });
  assert.ok(!rel.ok && rel.refusal.code === "session-dir-relative");
});

test("on Windows the npx entry runs through cmd /c and the folder uses Windows separators", () => {
  const r = toolEntry({ tool: "playwright-mcp", leg: "public", account: "work", seat: null, sessionDir: "C:\\Users\\a\\.agent-switch\\host\\browser\\s1", platform: "win32" });
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.entry.command, "cmd");
  assert.deepEqual(r.entry.args.slice(0, 2), ["/c", "npx"]);
  assert.ok(r.entry.args.includes("C:\\Users\\a\\.agent-switch\\host\\browser\\s1\\browser"));
});

// --- 3.2: the session start -------------------------------------------------------------------

test("the setting defaults off and names a tool, never a default one", () => {
  const root = tmp();
  try {
    const file = path.join(root, PUBLIC_LEG_SETTING);
    assert.equal(readPublicLeg(file), null);
    writePublicLeg(file, "chrome-devtools-mcp");
    assert.equal(readPublicLeg(file), "chrome-devtools-mcp");
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.throws(() => writePublicLeg(file, "browser-use"), /unknown browser tool/);
    writePublicLeg(file, null);
    assert.equal(readPublicLeg(file), null);
    fs.writeFileSync(file, '{"publicLeg":"not-a-tool"}\r\n');
    assert.equal(readPublicLeg(file), null, "an unknown stored tool reads as off");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("setting off: the start's args are unchanged and nothing is written", () => {
  const root = tmp();
  try {
    const r = sessionBrowserArgs({ provider: "claude", root, sessionId: "11111111-2222-3333-4444-555555555555", tool: null, account: "work" });
    assert.deepEqual(r.args, []);
    assert.equal(r.file, null);
    assert.equal(fs.existsSync(path.join(root, "host")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("setting on, claude: --mcp-config names a 0600 per-session file; no global host file is written", () => {
  const root = tmp();
  const home = path.join(root, "fake-home");
  fs.mkdirSync(home);
  try {
    const id = "11111111-2222-3333-4444-555555555555";
    const r = sessionBrowserArgs({ provider: "claude", root, sessionId: id, tool: "playwright-mcp", account: "work" });
    const dir = sessionBrowserDir(root, id);
    assert.equal(r.file, path.join(dir, "mcp.json"));
    assert.deepEqual(r.args, [`--mcp-config=${r.file}`], "the = form: --mcp-config takes several values and would swallow a prompt");
    const cfg = JSON.parse(fs.readFileSync(r.file!, "utf8"));
    assert.ok(cfg.mcpServers["playwright"]);
    assert.ok(cfg.mcpServers["playwright"].args.includes(path.join(dir, "browser")));
    assert.ok(fs.statSync(path.join(dir, "browser")).isDirectory(), "the temporary browser folder exists");
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(r.file!).mode & 0o777, 0o600);
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
    }
    assert.deepEqual(fs.readdirSync(home), [], "nothing global: no .claude.json, settings.json or .mcp.json");
    assert.deepEqual(fs.readdirSync(root).sort(), ["fake-home", "host"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

for (const provider of ["codex", "antigravity"]) {
  test(`setting on, ${provider}: no per-session MCP flag, so the start is unchanged`, () => {
    const root = tmp();
    try {
      const r = sessionBrowserArgs({ provider, root, sessionId: "11111111-2222-3333-4444-555555555555", tool: "chrome-devtools-mcp", account: "work" });
      assert.deepEqual(r.args, []);
      assert.equal(r.file, null);
      assert.equal(fs.existsSync(path.join(root, "host")), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
}

test("the end removes the session's file and browser folder; the sweep removes only folders of gone sessions", () => {
  const root = tmp();
  try {
    const a = "aaaaaaaa-2222-3333-4444-555555555555";
    const b = "bbbbbbbb-2222-3333-4444-555555555555";
    sessionBrowserArgs({ provider: "claude", root, sessionId: a, tool: "playwright-mcp", account: "work" });
    sessionBrowserArgs({ provider: "claude", root, sessionId: b, tool: "chrome-devtools-mcp", account: "work" });
    fs.writeFileSync(path.join(sessionBrowserDir(root, a), "browser", "Cookies"), "x");
    removeSessionBrowser(root, a);
    assert.equal(fs.existsSync(sessionBrowserDir(root, a)), false);
    assert.equal(fs.existsSync(sessionBrowserDir(root, b)), true);
    removeSessionBrowser(root, a); // twice is fine
    const c = "cccccccc-2222-3333-4444-555555555555";
    sessionBrowserArgs({ provider: "claude", root, sessionId: c, tool: "playwright-mcp", account: "work" });
    assert.deepEqual(sweepSessionBrowsers(root, new Set([c])), [b]);
    assert.equal(fs.existsSync(sessionBrowserDir(root, b)), false);
    assert.equal(fs.existsSync(sessionBrowserDir(root, c)), true);
    assert.deepEqual(sweepSessionBrowsers(path.join(root, "nothing-here"), new Set()), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a session id cannot steer the folder out of the session area", () => {
  const root = path.join(os.tmpdir(), "asw-entry-fixed");
  const d = sessionBrowserDir(root, "../../etc");
  assert.equal(path.dirname(d), path.join(root, "host", "browser"));
});

test("the sweep at a start spares a young folder: a parallel start may not have reached the registry yet", () => {
  const root = tmp();
  try {
    const id = "dddddddd-2222-3333-4444-555555555555";
    sessionBrowserArgs({ provider: "claude", root, sessionId: id, tool: "playwright-mcp", account: "work" });
    assert.deepEqual(sweepSessionBrowsers(root, new Set(), 60_000), []);
    assert.deepEqual(sweepSessionBrowsers(root, new Set(), 60_000, Date.now() + 61_000), [id]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the session row's browser facts: the public leg only when the session has its own file, with the account's origin count", () => {
  const root = tmp();
  const none = () => null;
  const two = () => ({ ...seat, origins: [...seat.origins, { origin: "https://*.example.org", mode: "read" as const }] });
  // No file: nothing extra on the row.
  assert.deepEqual(sessionBrowserFacts(root, "claude", "s1", "work", two), {});
  sessionBrowserArgs({ provider: "claude", root, sessionId: "s1", tool: BROWSER_TOOLS[0].id, account: "work" });
  assert.deepEqual(sessionBrowserFacts(root, "claude", "s1", "work", two), { browserLeg: "public", browserOrigins: 2, browserGate: "advisory" });
  // No agent seat on the account: the leg, and no count.
  assert.deepEqual(sessionBrowserFacts(root, "claude", "s1", "work", none), { browserLeg: "public", browserOrigins: null, browserGate: "advisory" });
  // Codex and Antigravity never get the file, so a same-named folder says nothing about them.
  assert.deepEqual(sessionBrowserFacts(root, "codex", "s1", "work", two), {});
  // Never the signed-in leg (owner decision BQ2 is open).
  assert.ok(!JSON.stringify(sessionBrowserFacts(root, "claude", "s1", "work", two)).includes("signed-in"));
  removeSessionBrowser(root, "s1");
  assert.deepEqual(sessionBrowserFacts(root, "claude", "s1", "work", two), {});
  fs.rmSync(root, { recursive: true, force: true });
});

test("the row says how far the gate reaches: recorded in the chat (the interposer sees every call), advisory in the terminal (stop rule 0.6)", () => {
  const root = tmp();
  try {
    const two = () => seat;
    sessionBrowserArgs({ provider: "claude", root, sessionId: "s1", tool: BROWSER_TOOLS[0].id, account: "work" });
    assert.equal(sessionBrowserFacts(root, "claude", "s1", "work", two, () => true).browserGate, "recorded", "parked for the chat: the bridge's interposer sees each call");
    assert.equal(sessionBrowserFacts(root, "claude", "s1", "work", two, () => false).browserGate, "advisory", "in its terminal: no hook hands Nexus the call");
    assert.equal(sessionBrowserFacts(root, "claude", "s1", "work", two).browserGate, "advisory", "not known to be in a chat: advisory, never more");
    removeSessionBrowser(root, "s1");
    assert.deepEqual(sessionBrowserFacts(root, "claude", "s1", "work", two, () => true), {}, "no file, no gate claim");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a chat on a hosted session finds the session's own tool file, also from a later part of its conversation", () => {
  const root = tmp();
  try {
    const hosted = [{ key: "claude/work/h1", provider: "claude", sessionId: "h1" }, { key: "codex/work/c1", provider: "codex", sessionId: "c1" }];
    assert.equal(hostedBrowserConfig(root, "claude/work/h1", hosted), null, "no file: nothing to pass");
    sessionBrowserArgs({ provider: "claude", root, sessionId: "h1", tool: BROWSER_TOOLS[0].id, account: "work" });
    const file = path.join(sessionBrowserDir(root, "h1"), "mcp.json");
    assert.equal(hostedBrowserConfig(root, "claude/work/h1", hosted), file);
    assert.equal(hostedBrowserConfig(root, "claude/work/later", hosted, ["claude/work/h1", "claude/work/later"]), file, "a clear moved the chat on; the window is registered under the first part");
    assert.equal(hostedBrowserConfig(root, "claude/work/other", hosted), null, "a session Nexus does not host gets nothing");
    assert.equal(hostedBrowserConfig(root, "codex/work/c1", hosted), null, "only Claude takes the file");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
