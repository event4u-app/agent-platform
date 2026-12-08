import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-seat-"));
process.env.AGENT_SWITCH_HOME = home;
const seats = await import("../src/browser-seat.js");
const { readSeatAt, writeSeatAt, seatFileIn, seatOf, settleBrand, witnessSeatAt, planOpen, seatProblems, sharedNativeProfiles, linkConflict, webUrl, removalNote, PLAYWRIGHT_BRAND } = seats;
const { ownFolderLaunchPlan, linkedLaunchPlan, plainLaunchPlan, wrapperScript, nativeDataDir, parseLocalState, nativeProfiles } = await import("../src/browsers.js");
const { profileDir } = await import("../src/profiles.js");

const NOW = new Date("2026-11-29T10:00:00.000Z");
const CHROME = "/Applications/Google Chrome.app";
const BRAVE = "/Applications/Brave Browser.app";
const FIREFOX = "/Applications/Firefox.app";

let n = 0;
function freshProfile(): string {
  const dir = path.join(home, "claude", `p${++n}`);
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  return dir;
}

function deps(present: string[] = [CHROME, BRAVE, FIREFOX], extra: string[] = []) {
  const set = new Set([...present, ...extra]);
  return { platform: "darwin" as NodeJS.Platform, home: "/Users/u", exists: (p: string) => set.has(p), which: () => null };
}

// --- 1.1 the record ---------------------------------------------------------

test("browser.json: own-folder shape, beside account.json, no cookie or token fields", () => {
  const dir = freshProfile();
  writeSeatAt(dir, { kind: "own-folder", browser: "chrome", path: "browser", createdBy: "chrome", witness: null, cookies: "x", token: "sk-ant" } as never);
  const text = fs.readFileSync(seatFileIn(dir), "utf8");
  assert.deepEqual(JSON.parse(text), { kind: "own-folder", browser: "chrome", path: "browser", createdBy: "chrome", witness: null });
  assert.doesNotMatch(text, /cookie|token|sk-ant/i);
  assert.equal(path.dirname(seatFileIn(dir)), dir);
  if (process.platform !== "win32") assert.equal(fs.statSync(seatFileIn(dir)).mode & 0o777, 0o600);
});

test("browser.json: linked shape round-trips; unknown kind or malformed reads as no seat", () => {
  const dir = freshProfile();
  const linked = { kind: "linked", browser: "chrome", dataDir: "/Users/u/Library/Application Support/Google/Chrome", profileDirectory: "Profile 1", profileName: "Work", profileEmail: "a@example.com", witness: null } as const;
  writeSeatAt(dir, linked);
  assert.deepEqual(readSeatAt(dir), linked);
  fs.writeFileSync(seatFileIn(dir), JSON.stringify({ kind: "guess" }));
  assert.equal(readSeatAt(dir), null);
  fs.writeFileSync(seatFileIn(dir), "{ nope");
  assert.equal(readSeatAt(dir), null);
});

test("seatOf reads the profile's own record", () => {
  const dir = profileDir("codex", "work");
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(seatOf("codex", "work"), null, "no record, no folder: no seat");
  writeSeatAt(dir, { kind: "none", browser: null, witness: null });
  assert.equal(seatOf("codex", "work")?.kind, "none");
});

// --- 1.3 adoption -----------------------------------------------------------

test("adoption: an existing browser/ folder without a record reads as an own folder of unknown brand", () => {
  const dir = freshProfile();
  fs.mkdirSync(path.join(dir, "browser"));
  assert.deepEqual(readSeatAt(dir), { kind: "own-folder", browser: null, path: "browser", createdBy: null, witness: null, adopted: true });
  assert.equal(fs.existsSync(seatFileIn(dir)), false, "reading writes nothing");
});

test("settleBrand: the first open records its brand; a known brand is never replaced", () => {
  const dir = freshProfile();
  fs.mkdirSync(path.join(dir, "browser"));
  const settled = settleBrand(dir, readSeatAt(dir) as never, "brave");
  assert.equal(settled.createdBy, "brave");
  assert.equal(settled.browser, "brave");
  assert.deepEqual(JSON.parse(fs.readFileSync(seatFileIn(dir), "utf8")).createdBy, "brave");
  assert.throws(() => settleBrand(dir, readSeatAt(dir) as never, "chrome"), /created by brave/);
});

// --- 3.2 the witness --------------------------------------------------------

test("witness: written for an existing seat, never creates one", () => {
  const dir = freshProfile();
  assert.equal(witnessSeatAt(dir, "a@example.com", NOW), null);
  assert.equal(fs.existsSync(seatFileIn(dir)), false);
  writeSeatAt(dir, { kind: "own-folder", browser: "chrome", path: "browser", createdBy: "chrome", witness: null });
  assert.deepEqual(witnessSeatAt(dir, "a@example.com", NOW)?.witness, { account: "a@example.com", at: NOW.toISOString() });
  assert.deepEqual(readSeatAt(dir)?.witness, { account: "a@example.com", at: NOW.toISOString() });
  writeSeatAt(dir, { kind: "none", browser: null, witness: null });
  assert.equal(witnessSeatAt(dir, "a@example.com", NOW), null, "no seat kind holds no witness");
});

// --- 2.1 launch plans (pure) ------------------------------------------------

test("launch plan: Chromium own folder on macOS and Linux, new window only when asked, no automation flags", () => {
  const mac = ownFolderLaunchPlan("darwin", CHROME, "/p/browser", "https://claude.ai/", false);
  assert.deepEqual(mac, { command: "/usr/bin/open", args: ["-na", CHROME, "--args", "--user-data-dir=/p/browser", "--no-first-run", "--no-default-browser-check", "https://claude.ai/"] });
  const linux = ownFolderLaunchPlan("linux", "/usr/bin/google-chrome", "/p/browser", "https://claude.ai/", true);
  assert.deepEqual(linux, { command: "/usr/bin/google-chrome", args: ["--user-data-dir=/p/browser", "--no-first-run", "--no-default-browser-check", "--new-window", "https://claude.ai/"] });
  for (const p of [mac, linux]) assert.ok(!p.args.some((a) => /remote-debugging|enable-automation|headless/.test(a)));
});

test("launch plan: Chromium linked profile picks the profile directory, nothing else", () => {
  const plan = linkedLaunchPlan("darwin", CHROME, "/Users/u/Library/Application Support/Google/Chrome", "Profile 1", "https://chatgpt.com/", true);
  assert.deepEqual(plan.args, ["-na", CHROME, "--args", "--user-data-dir=/Users/u/Library/Application Support/Google/Chrome", "--profile-directory=Profile 1", "--new-window", "https://chatgpt.com/"]);
});

test("launch plan: other browsers open plainly", () => {
  assert.deepEqual(plainLaunchPlan("darwin", FIREFOX, "https://claude.ai/"), { command: "/usr/bin/open", args: ["-a", FIREFOX, "https://claude.ai/"] });
  assert.deepEqual(plainLaunchPlan("linux", "/usr/bin/firefox", "https://claude.ai/"), { command: "/usr/bin/firefox", args: ["https://claude.ai/"] });
});

test("wrapperScript: a plan without a URL becomes a $BROWSER wrapper, every argument quoted", () => {
  const s = wrapperScript(linkedLaunchPlan("darwin", CHROME, "/a/Bob's", "Profile 1", null, false));
  assert.equal(s, `#!/bin/sh\nexec '/usr/bin/open' '-na' '/Applications/Google Chrome.app' '--args' '--user-data-dir=/a/Bob'\\''s' '--profile-directory=Profile 1' "$@"\n`);
});

test("web URLs: provider home and best-known usage page", () => {
  assert.equal(webUrl("claude", false), "https://claude.ai/");
  assert.equal(webUrl("claude", true), "https://claude.ai/settings/usage");
  assert.equal(webUrl("codex", false), "https://chatgpt.com/");
  assert.equal(webUrl("codex", true), "https://chatgpt.com/codex/settings/usage");
  assert.equal(webUrl("antigravity", true), webUrl("antigravity", false), "no usage page known: home");
});

// --- 2.3 native profiles (Local State only) ---------------------------------

test("Local State: directory, name and e-mail from profile.info_cache only", () => {
  const fixture = JSON.stringify({
    browser: { enabled_labs_experiments: [] },
    profile: {
      info_cache: {
        Default: { name: "Person 1", user_name: "" },
        "Profile 1": { name: "Work", user_name: "a@example.com", gaia_name: "A" },
        "Profile 3": { name: "Side", user_name: "b@example.com" },
      },
    },
  });
  assert.deepEqual(parseLocalState(fixture), [
    { directory: "Default", name: "Person 1", email: null },
    { directory: "Profile 1", name: "Work", email: "a@example.com" },
    { directory: "Profile 3", name: "Side", email: "b@example.com" },
  ]);
  assert.deepEqual(parseLocalState("{ broken"), []);
  assert.deepEqual(parseLocalState(JSON.stringify({ profile: {} })), []);
});

test("native profiles: read only the browser's Local State file, per platform", () => {
  assert.equal(nativeDataDir("chrome", "darwin", "/Users/u"), "/Users/u/Library/Application Support/Google/Chrome");
  assert.equal(nativeDataDir("brave", "linux", "/home/u"), "/home/u/.config/BraveSoftware/Brave-Browser");
  assert.equal(nativeDataDir("firefox", "darwin", "/Users/u"), null, "not Chromium: no profile list");
  const read: string[] = [];
  const got = nativeProfiles("chrome", { platform: "darwin", home: "/Users/u", read: (p) => (read.push(p), JSON.stringify({ profile: { info_cache: { Default: { name: "Me" } } } })) });
  assert.deepEqual(got, [{ directory: "Default", name: "Me", email: null }]);
  assert.deepEqual(read, ["/Users/u/Library/Application Support/Google/Chrome/Local State"]);
  assert.equal(nativeProfiles("chrome", { platform: "darwin", home: "/Users/u", read: () => null }), null, "not installed / no file");
});

// --- 1.4 guards + 2.1 planning ----------------------------------------------

const ownChrome = { kind: "own-folder", browser: "chrome", path: "browser", createdBy: "chrome", witness: null } as const;

test("planOpen: own folder opens in its creating brand", () => {
  const r = planOpen({ seat: ownChrome, profileDir: "/p", url: "https://claude.ai/", newWindow: false, deps: deps([CHROME], ["/p/browser"]) });
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.browser, "chrome");
    assert.deepEqual(r.plan.args.slice(0, 4), ["-na", CHROME, "--args", "--user-data-dir=/p/browser"]);
  }
});

test("planOpen: a profile folder keeps its own separators, so the plan is the same on every OS", () => {
  const win = planOpen({ seat: ownChrome, profileDir: "C:\\Users\\u\\.agent-switch\\claude\\work", url: null, newWindow: false, deps: deps([CHROME], ["C:\\Users\\u\\.agent-switch\\claude\\work\\browser"]) });
  assert.equal(win.ok, true);
  if (win.ok) assert.ok(win.plan.args.includes("--user-data-dir=C:\\Users\\u\\.agent-switch\\claude\\work\\browser"));
  const posix = planOpen({ seat: ownChrome, profileDir: "/p", url: null, newWindow: false, deps: deps([CHROME], ["/p/browser"]) });
  assert.equal(posix.ok, true);
  if (posix.ok) assert.ok(posix.plan.args.includes("--user-data-dir=/p/browser"));
});

test("planOpen: another brand than createdBy is refused and offers new-folder (constraint 4)", () => {
  const r = planOpen({ seat: ownChrome, profileDir: "/p", url: "u", newWindow: false, override: "brave", deps: deps([CHROME, BRAVE], ["/p/browser"]) });
  assert.equal(r.ok, false);
  if (!r.ok) assert.deepEqual(r.refusal, { code: "brand-mismatch", createdBy: "chrome", asked: "brave" });
});

test("planOpen: seat browser missing and own folder gone are refusals, never the default profile (constraint 7)", () => {
  const missing = planOpen({ seat: ownChrome, profileDir: "/p", url: "u", newWindow: false, deps: deps([BRAVE], ["/p/browser"]) });
  assert.deepEqual(!missing.ok && missing.refusal, { code: "browser-missing", browser: "chrome" });
  const gone = planOpen({ seat: ownChrome, profileDir: "/p", url: "u", newWindow: false, deps: deps([CHROME]) });
  assert.deepEqual(!gone.ok && gone.refusal, { code: "own-folder-missing", path: "/p/browser" });
});

test("planOpen: an adopted folder settles on the first Chromium brand; no seat creates one (DP-a)", () => {
  const adopted = { kind: "own-folder", browser: null, path: "browser", createdBy: null, witness: null, adopted: true } as const;
  const r = planOpen({ seat: adopted, profileDir: "/p", url: "u", newWindow: false, deps: deps([FIREFOX, BRAVE], ["/p/browser"]) });
  assert.equal(r.ok && r.settle, "brave");
  const fresh = planOpen({ seat: null, profileDir: "/p", url: "u", newWindow: false, deps: deps([CHROME]) });
  assert.equal(fresh.ok && fresh.settle, "chrome");
  assert.equal(fresh.ok && fresh.createFolder, "/p/browser");
  const none = planOpen({ seat: null, profileDir: "/p", url: "u", newWindow: false, deps: deps([FIREFOX]) });
  assert.deepEqual(!none.ok && none.refusal, { code: "no-chromium" });
});

test("planOpen: linked profile opens with its profile directory; another brand is refused", () => {
  const linked = { kind: "linked", browser: "chrome", dataDir: "/d", profileDirectory: "Profile 1", profileName: "W", profileEmail: null, witness: null } as const;
  const r = planOpen({ seat: linked, profileDir: "/p", url: "u", newWindow: true, deps: deps([CHROME], ["/d/Profile 1"]) });
  assert.ok(r.ok && r.plan.args.includes("--profile-directory=Profile 1") && r.plan.args.includes("--new-window"));
  const gone = planOpen({ seat: linked, profileDir: "/p", url: "u", newWindow: false, deps: deps([CHROME]) });
  assert.deepEqual(!gone.ok && gone.refusal, { code: "linked-profile-missing", path: "/d/Profile 1" });
  const other = planOpen({ seat: linked, profileDir: "/p", url: "u", newWindow: false, override: "brave", deps: deps([CHROME, BRAVE], ["/d/Profile 1"]) });
  assert.deepEqual(!other.ok && other.refusal, { code: "brand-mismatch", createdBy: "chrome", asked: "brave" });
});

test("planOpen: an explicit non-Chromium browser opens plainly with a note (DP-e); none / agent-browser refuse", () => {
  const r = planOpen({ seat: null, profileDir: "/p", url: "u", newWindow: false, override: "firefox", deps: deps() });
  assert.ok(r.ok && r.plan.args[0] === "-a" && /cannot choose a profile/.test(r.note ?? ""));
  assert.equal(r.ok && r.settle, undefined, "nothing recorded for a plain open");
  const none = planOpen({ seat: { kind: "none", browser: null, witness: null }, profileDir: "/p", url: "u", newWindow: false, deps: deps() });
  assert.deepEqual(!none.ok && none.refusal, { code: "seat-none" });
  const ab = planOpen({ seat: { kind: "agent-browser", browser: "agent-browser", profile: "x", witness: null }, profileDir: "/p", url: "u", newWindow: false, deps: deps() });
  assert.deepEqual(!ab.ok && ab.refusal, { code: "agent-browser-unbuilt" });
});

test("seatProblems: what doctor reports for a recorded seat", () => {
  assert.deepEqual(seatProblems(ownChrome, "/p", deps([CHROME], ["/p/browser"])), []);
  assert.deepEqual(seatProblems(ownChrome, "/p", deps([])), [{ code: "browser-missing", browser: "chrome" }, { code: "own-folder-missing", path: "/p/browser" }]);
  assert.deepEqual(seatProblems({ ...ownChrome, browser: "brave" }, "/p", deps([CHROME, BRAVE], ["/p/browser"])), [{ code: "brand-mismatch", createdBy: "chrome", asked: "brave" }]);
  const playwright = { ...ownChrome, browser: PLAYWRIGHT_BRAND, createdBy: PLAYWRIGHT_BRAND };
  assert.deepEqual(seatProblems(playwright, "/p", deps([], ["/p/browser"])), [], "Playwright's own folder needs no installed browser");
});

test("DP-d: two accounts of one provider on one native profile", () => {
  const l = (dir: string) => ({ kind: "linked", browser: "chrome", dataDir: "/d", profileDirectory: dir, profileName: null, profileEmail: null, witness: null }) as const;
  const rows = [
    { provider: "claude" as const, name: "a", seat: l("Profile 1") },
    { provider: "claude" as const, name: "b", seat: l("Profile 1") },
    { provider: "codex" as const, name: "c", seat: l("Profile 1") },
    { provider: "claude" as const, name: "d", seat: l("Profile 2") },
  ];
  assert.deepEqual(sharedNativeProfiles(rows), [{ provider: "claude", browser: "chrome", profileDirectory: "Profile 1", names: ["a", "b"] }]);
  assert.equal(linkConflict(rows, "claude", "d", "chrome", "/d", "Profile 1"), "a");
  assert.equal(linkConflict(rows, "claude", "a", "chrome", "/d", "Profile 1"), "b");
  assert.equal(linkConflict(rows, "codex", "z", "chrome", "/d", "Profile 2"), null, "another provider may share it");
});

test("removalNote (2.4): an own folder is named for deletion; a linked profile is left alone", () => {
  assert.match(removalNote(ownChrome, "/p") ?? "", /own browser folder/);
  const linked = { kind: "linked", browser: "chrome", dataDir: "/d", profileDirectory: "Profile 1", profileName: "Work", profileEmail: null, witness: null } as const;
  assert.match(removalNote(linked, "/p") ?? "", /not touched/);
  assert.equal(removalNote(null, "/p"), null);
});

test("doctor: one row per seat problem and per shared native profile; healthy seats stay quiet", async () => {
  const { browserSeatChecks } = await import("../src/doctor.js");
  const l = { kind: "linked", browser: "chrome", dataDir: "/d", profileDirectory: "Profile 1", profileName: null, profileEmail: null, witness: null } as const;
  const rows = [
    { provider: "claude" as const, name: "ok", seat: ownChrome },
    { provider: "claude" as const, name: "gone", seat: { ...ownChrome, path: "/elsewhere" } },
    { provider: "claude" as const, name: "a", seat: l },
    { provider: "claude" as const, name: "b", seat: l },
    { provider: "claude" as const, name: "none", seat: null },
  ];
  const checks = browserSeatChecks(rows, (_p, name) => `/root/${name}`, deps([CHROME], ["/root/ok/browser", "/d/Profile 1"]));
  assert.deepEqual(checks.map((c) => [c.id, c.status]), [
    ["browser-seat-claude-gone", "warn"],
    ["browser-seat-shared-claude-chrome-Profile 1", "warn"],
  ]);
  assert.match(checks[0]!.fix ?? "", /browser new-folder gone/);
  assert.match(checks[1]!.detail, /a, b/);
});

test("planOpen: Playwright's Chromium only as the last resort, with its own folder, and then only it (DP-b)", () => {
  const r = planOpen({ seat: null, profileDir: "/p", url: "https://claude.ai/", newWindow: false, lastResort: true, deps: deps([FIREFOX]) });
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.plan, { command: PLAYWRIGHT_BRAND, args: ["/p/browser", "https://claude.ai/"] });
    assert.equal(r.settle, PLAYWRIGHT_BRAND);
  }
  const withChrome = planOpen({ seat: null, profileDir: "/p", url: "u", newWindow: false, lastResort: true, deps: deps([CHROME]) });
  assert.equal(withChrome.ok && withChrome.browser, "chrome", "a supported browser wins");
  const pwSeat = { ...ownChrome, browser: PLAYWRIGHT_BRAND, createdBy: PLAYWRIGHT_BRAND };
  const again = planOpen({ seat: pwSeat, profileDir: "/p", url: "u", newWindow: false, deps: deps([CHROME], ["/p/browser"]) });
  assert.equal(again.ok && again.plan.command, PLAYWRIGHT_BRAND, "its folder stays Playwright's");
  const other = planOpen({ seat: pwSeat, profileDir: "/p", url: "u", newWindow: false, override: "chrome", deps: deps([CHROME], ["/p/browser"]) });
  assert.equal(!other.ok && other.refusal.code, "brand-mismatch");
});

test("planLink: a native profile found in Local State becomes a linked seat; others are refused", () => {
  const { planLink } = seats;
  const localState = JSON.stringify({ profile: { info_cache: { "Profile 1": { name: "Work", user_name: "a@example.com" } } } });
  const d = { ...deps([CHROME, FIREFOX]), read: (p: string) => (p === "/Users/u/Library/Application Support/Google/Chrome/Local State" ? localState : null) };
  const ok = planLink([], "claude", "a", "chrome", "Profile 1", d);
  assert.deepEqual(ok, { ok: true, seat: { kind: "linked", browser: "chrome", dataDir: "/Users/u/Library/Application Support/Google/Chrome", profileDirectory: "Profile 1", profileName: "Work", profileEmail: "a@example.com", witness: null } });
  const unknown = planLink([], "claude", "a", "chrome", "Profile 9", d);
  assert.ok(!unknown.ok && /no profile "Profile 9"/.test(unknown.error));
  const firefox = planLink([], "claude", "a", "firefox", "default", d);
  assert.ok(!firefox.ok && /cannot choose a profile/.test(firefox.error));
  const missing = planLink([], "claude", "a", "brave", "Default", d);
  assert.ok(!missing.ok && /not installed/.test(missing.error));
  const taken = planLink([{ provider: "claude", name: "b", seat: ok.ok ? ok.seat : null }], "claude", "a", "chrome", "Profile 1", d);
  assert.ok(!taken.ok && /already linked to claude\/b/.test(taken.error), "DP-d");
});

test("planSignIn (3.1): no seat or a 'none' seat keeps today's sign-in; a seat gives a URL-less plan for $BROWSER", () => {
  const { planSignIn } = seats;
  assert.equal(planSignIn(null, "/p", deps()), null);
  assert.equal(planSignIn({ kind: "none", browser: null, witness: null }, "/p", deps()), null);
  const r = planSignIn(ownChrome, "/p", deps([CHROME], ["/p/browser"]));
  assert.ok(r && r.ok);
  if (r && r.ok) {
    assert.deepEqual(r.plan.args, ["-na", CHROME, "--args", "--user-data-dir=/p/browser", "--no-first-run", "--no-default-browser-check"]);
    assert.match(wrapperScript(r.plan), /--no-default-browser-check' "\$@"\n$/);
  }
  const refused = planSignIn(ownChrome, "/p", deps([BRAVE], ["/p/browser"]));
  assert.deepEqual(refused && !refused.ok && refused.refusal, { code: "browser-missing", browser: "chrome" });
});

test("BQ7 option 1: the Agent Browser discovery is withdrawn, the kind stays refused, nothing runs agent-browser (6.2)", () => {
  const nx = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."); // dist-test/tests → the app
  const contract = fs.readFileSync(path.join(nx, "docs/contracts/browser-seat.md"), "utf8");
  assert.doesNotMatch(contract, /agent-browser --json/, "no discovery command in the contract");
  assert.doesNotMatch(contract, /agent-browser open/, "no open command in the contract");
  assert.match(contract, /withdrawn/i, "the contract says the discovery is withdrawn");
  const ab = planOpen({ seat: { kind: "agent-browser", browser: "agent-browser", profile: "x", witness: null }, profileDir: "/p", url: "u", newWindow: false, deps: deps() });
  assert.deepEqual(!ab.ok && ab.refusal, { code: "agent-browser-unbuilt" });
  // No spawn or exec of a binary named agent-browser anywhere in the CLI's sources.
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".ts") ? [path.join(d, e.name)] : []));
  const spawns = walk(path.join(nx, "src")).filter((f) => /(spawn|exec|execFile|spawnSync|execFileSync)(Sync)?\(\s*["'`]agent-browser["'`]/.test(fs.readFileSync(f, "utf8")));
  assert.deepEqual(spawns, []);
});
