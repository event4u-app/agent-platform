import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// A throw-away state root: nothing here reads or writes the person's own folders.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-aseat-"));
process.env.AGENT_SWITCH_HOME = home;
const aseat = await import("../src/agent-seat.js");
const {
  ACT_ALLOWED,
  AGENT_FOLDER,
  AGENT_LOCK_FILE,
  AGENT_SEAT_FILE,
  agentFolderPath,
  agentSeatFileIn,
  agentSeatOf,
  agentSeatProblems,
  agentSeatRefusalMessage,
  checkOrigin,
  inspectAgentSeatAt,
  planAgentSeatOpen,
  readAgentSeatAt,
  recordAgentOpenAt,
  validateAgentSeat,
  writeAgentSeatAt,
} = aseat;
const { profileDir } = await import("../src/profiles.js");

const CHROME = "/Applications/Google Chrome.app";
const BRAVE = "/Applications/Brave Browser.app";
const FIREFOX = "/Applications/Firefox.app";

let n = 0;
function freshProfile(): string {
  const dir = path.join(home, "claude", `p${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Fixture deps: nothing touches the disk; every path is what the test says. */
function deps(present: string[] = [CHROME, BRAVE, FIREFOX], o: { platform?: NodeJS.Platform; links?: string[]; real?: Record<string, string> } = {}) {
  const set = new Set(present);
  const links = new Set(o.links ?? []);
  return {
    platform: o.platform ?? ("darwin" as NodeJS.Platform),
    home: "/Users/u",
    exists: (p: string) => set.has(p),
    which: () => null,
    realpath: (p: string) => (o.real?.[p] ?? (set.has(p) ? p : null)),
    isSymlink: (p: string) => links.has(p),
  };
}

const seat = (over: Record<string, unknown> = {}) => ({ browser: "chrome", path: AGENT_FOLDER, createdBy: "chrome", origins: [], evaluate: false as const, openedByUser: null, ...over });

// --- 1.1 the record ---------------------------------------------------------

test("agent-seat.json: beside browser.json, 0600, only the contract's fields (T2)", () => {
  const dir = path.join(home, "claude", `new${++n}`);
  writeAgentSeatAt(dir, { ...seat(), origins: [{ origin: "https://example.com", mode: "read" }], cookies: "c=1", token: "sk-ant-x", password: "hunter2", localStorage: { a: 1 }, dataDir: "/x", profileDirectory: "Default" } as never);
  const text = fs.readFileSync(agentSeatFileIn(dir), "utf8");
  assert.deepEqual(JSON.parse(text), { browser: "chrome", path: AGENT_FOLDER, createdBy: "chrome", origins: [{ origin: "https://example.com", mode: "read" }], evaluate: false, openedByUser: null });
  assert.doesNotMatch(text, /cookie|token|password|storage|hunter2|sk-ant|dataDir|profileDirectory/i);
  assert.equal(path.dirname(agentSeatFileIn(dir)), dir);
  assert.equal(path.basename(agentSeatFileIn(dir)), AGENT_SEAT_FILE);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(agentSeatFileIn(dir)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(dir).mode & 0o077, 0, "a profile dir it makes is owner-only");
  }
  assert.deepEqual(readAgentSeatAt(dir), JSON.parse(text));
});

test("the normalized record has no field that could hold a credential (T2)", () => {
  const full = validateAgentSeat({ ...seat(), origins: [{ origin: "https://a.example.com", mode: "read" }], openedByUser: "2026-12-08T10:00:00.000Z" });
  assert.ok(full.ok);
  const keys = (v: unknown): string[] => (v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => [k, ...keys(x)]) : []);
  const all = keys(full.ok && full.seat);
  assert.ok(all.length >= 8, "every field is populated, so every key is seen");
  for (const k of all) assert.doesNotMatch(k, /cookie|token|password|storage|credential|secret/i, `field ${k}`);
});

test("evaluate is always false; a hand-written true reads as false", () => {
  const dir = freshProfile();
  fs.writeFileSync(agentSeatFileIn(dir), JSON.stringify({ ...seat(), evaluate: true }));
  assert.equal(readAgentSeatAt(dir)?.evaluate, false);
});

test("the folder is fixed: an absolute, escaping or other path is refused by writer and reader (T1)", () => {
  const dir = freshProfile();
  for (const [p, code] of [
    ["/Users/u/Library/Application Support/Google/Chrome", "path-absolute"],
    ["C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data", "path-absolute"],
    ["../browser", "path-escapes"],
    ["agent-browser/../browser", "path-escapes"],
    ["browser", "path-not-fixed"],
  ] as const) {
    const v = validateAgentSeat(seat({ path: p }));
    assert.equal(!v.ok && v.refusal.code, code, p);
    assert.throws(() => writeAgentSeatAt(dir, seat({ path: p }) as never), new RegExp(code === "path-not-fixed" ? "agent-browser" : "folder"));
    fs.writeFileSync(agentSeatFileIn(dir), JSON.stringify(seat({ path: p })));
    assert.equal(readAgentSeatAt(dir), null, `reader refuses ${p}`);
    assert.equal(inspectAgentSeatAt(dir).refused?.code, code);
  }
});

test("unknown shape or malformed JSON reads as no agent seat", () => {
  const dir = freshProfile();
  assert.deepEqual(inspectAgentSeatAt(dir), { seat: null, refused: null });
  fs.writeFileSync(agentSeatFileIn(dir), "{ nope");
  assert.equal(readAgentSeatAt(dir), null);
  fs.writeFileSync(agentSeatFileIn(dir), JSON.stringify({ path: AGENT_FOLDER }));
  assert.equal(readAgentSeatAt(dir), null, "no browser");
});

test("agentSeatOf reads the profile's own record", () => {
  const dir = profileDir("codex", "work");
  fs.mkdirSync(dir, { recursive: true });
  assert.equal(agentSeatOf("codex", "work"), null);
  writeAgentSeatAt(dir, seat());
  assert.equal(agentSeatOf("codex", "work")?.browser, "chrome");
});

// --- BQ2: act refused --------------------------------------------------------

test("act is refused while owner decision BQ2 is open (T5)", () => {
  assert.equal(ACT_ALLOWED, false);
  const v = validateAgentSeat(seat({ origins: [{ origin: "https://mail.example.com", mode: "act" }] }));
  assert.equal(!v.ok && v.refusal.code, "act-refused");
  assert.match(agentSeatRefusalMessage(!v.ok ? v.refusal : (null as never), "work", "work"), /owner decision BQ2 is open/);
  const dir = freshProfile();
  assert.throws(() => writeAgentSeatAt(dir, seat({ origins: [{ origin: "https://mail.example.com", mode: "act" }] }) as never), /owner decision BQ2 is open/);
  assert.equal(fs.existsSync(agentSeatFileIn(dir)), false, "nothing written");
  // A hand-edited file never grants act: it reads as read, and inspection says so.
  fs.writeFileSync(agentSeatFileIn(dir), JSON.stringify(seat({ origins: [{ origin: "https://mail.example.com", mode: "act" }] })));
  assert.deepEqual(readAgentSeatAt(dir)?.origins, [{ origin: "https://mail.example.com", mode: "read" }]);
  assert.equal(inspectAgentSeatAt(dir).refused?.code, "act-refused");
});

// --- T3: origins -------------------------------------------------------------

test("checkOrigin: scheme://host[:port], http or https, lowercased", () => {
  for (const [given, want] of [
    ["https://Example.COM", "https://example.com"],
    ["https://example.com/", "https://example.com"],
    ["http://localhost:8080", "http://localhost:8080"],
    ["https://*.mail.example.com", "https://*.mail.example.com"],
    ["https://*.example.com", "https://*.example.com"],
    ["https://127.0.0.1", "https://127.0.0.1"],
    ["  https://xn--bcher-kva.example  ", "https://xn--bcher-kva.example"],
  ]) {
    const r = checkOrigin(given!);
    assert.deepEqual(r, { ok: true, origin: want }, given);
  }
});

test("checkOrigin refuses wildcards that are too broad and anything that is not an origin (T3)", () => {
  for (const bad of [
    "*",
    "https://*",
    "https://*.com",
    "*.example.com",
    "https://ex*ample.com",
    "https://a.*.example.com",
    "ftp://example.com",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "https://example.com/inbox",
    "https://example.com?x=1",
    "https://example.com#top",
    "https://user:pass@example.com",
    "https://user@example.com",
    "https://example.com:0",
    "https://example.com:70000",
    "https://-bad.example.com",
    "https://exa_mple.com",
    "example.com",
    "",
  ]) {
    const r = checkOrigin(bad);
    assert.equal(r.ok, false, bad);
    assert.ok(!r.ok && r.reason.length > 0);
  }
});

test("a refused origin refuses the record; duplicates are kept once", () => {
  const v = validateAgentSeat(seat({ origins: [{ origin: "*", mode: "read" }] }));
  assert.equal(!v.ok && v.refusal.code, "origin-refused");
  const d = validateAgentSeat(seat({ origins: [{ origin: "https://a.example.com", mode: "read" }, { origin: "https://A.example.com/", mode: "read" }] }));
  assert.deepEqual(d.ok && d.seat.origins, [{ origin: "https://a.example.com", mode: "read" }]);
});

// --- 2.1 guards ----------------------------------------------------------------

const DIR = "/root/claude/work";
const AGENT = `${DIR}/${AGENT_FOLDER}`;
const codes = (r: { code: string }[]) => r.map((x) => x.code);

test("guard: a healthy agent seat has no problem", () => {
  assert.deepEqual(agentSeatProblems(seat(), DIR, null, deps([CHROME, AGENT])), []);
  assert.equal(agentFolderPath(DIR), AGENT);
});

test("guard: the agent folder missing", () => {
  assert.deepEqual(agentSeatProblems(seat(), DIR, null, deps([CHROME])), [{ code: "agent-folder-missing", path: AGENT }]);
});

test("guard: brand differs (createdBy vs browser)", () => {
  assert.deepEqual(codes(agentSeatProblems(seat({ browser: "brave", createdBy: "chrome" }), DIR, null, deps([CHROME, BRAVE, AGENT]))), ["brand-mismatch"]);
  assert.deepEqual(agentSeatProblems(seat({ createdBy: null }), DIR, null, deps([CHROME, AGENT])), [], "an unopened folder has no brand yet");
});

test("guard: a browser that cannot keep its own folder is refused", () => {
  assert.deepEqual(codes(agentSeatProblems(seat({ browser: "firefox", createdBy: null }), DIR, null, deps([FIREFOX, AGENT]))), ["browser-not-isolatable"]);
  assert.deepEqual(codes(agentSeatProblems(seat(), DIR, null, deps([BRAVE, AGENT]))), ["browser-missing"]);
});

test("guard: same folder as the user seat — equal, inside or containing (T1)", () => {
  const own = (p: string) => ({ kind: "own-folder" as const, browser: "chrome", path: p, createdBy: "chrome", witness: null });
  const d = deps([CHROME, AGENT]);
  assert.deepEqual(agentSeatProblems(seat(), DIR, own(AGENT_FOLDER), d), [{ code: "user-seat-folder", path: AGENT, other: AGENT, relation: "equal" }]);
  assert.deepEqual(agentSeatProblems(seat(), DIR, own(`${AGENT}/inner`), d), [{ code: "user-seat-folder", path: AGENT, other: `${AGENT}/inner`, relation: "contains" }]);
  assert.deepEqual(agentSeatProblems(seat(), DIR, own(DIR), d), [{ code: "user-seat-folder", path: AGENT, other: DIR, relation: "inside" }]);
  assert.deepEqual(agentSeatProblems(seat(), DIR, own("browser"), d), [], "the user seat's own browser/ folder is a sibling");
});

test("guard: equality is case-insensitive on macOS and Windows, not on Linux", () => {
  const own = { kind: "own-folder" as const, browser: "chrome", path: "/ROOT/Claude/Work/Agent-Browser", createdBy: "chrome", witness: null };
  assert.deepEqual(codes(agentSeatProblems(seat(), DIR, own, deps([CHROME, AGENT]))), ["user-seat-folder"]);
  const linux = deps([AGENT], { platform: "linux" });
  linux.which = ((b: string) => (b === "google-chrome" ? "/usr/bin/google-chrome" : null)) as never;
  assert.deepEqual(codes(agentSeatProblems(seat(), DIR, own, linux)), []);
  const winDir = "C:\\Users\\u\\.agent-switch\\claude\\work";
  const winOwn = { ...own, path: "c:\\users\\U\\.AGENT-SWITCH\\claude\\work\\agent-browser" };
  const win = agentSeatProblems(seat(), winDir, winOwn, { ...deps([`${winDir}\\agent-browser`], { platform: "win32" }) });
  assert.ok(codes(win).includes("user-seat-folder"), JSON.stringify(win));
});

test("guard: a linked profile or a browser's own data dir offered as the agent folder (T1)", () => {
  // The profile dir itself sits inside Chrome's data dir: the agent folder would be inside the person's profiles.
  const native = "/Users/u/Library/Application Support/Google/Chrome";
  const inside = `${native}/agents/work`;
  assert.deepEqual(agentSeatProblems(seat(), inside, null, deps([CHROME, `${inside}/${AGENT_FOLDER}`])), [{ code: "native-profile", path: `${inside}/${AGENT_FOLDER}`, other: native, relation: "inside" }]);
  // Resolved through realpath: a link elsewhere in the path that lands in Brave's data dir.
  const brave = "/Users/u/Library/Application Support/BraveSoftware/Brave-Browser";
  const viaLink = agentSeatProblems(seat(), DIR, null, deps([CHROME, AGENT], { real: { [AGENT]: `${brave}/Default` } }));
  assert.deepEqual(codes(viaLink), ["native-profile"]);
  // A linked user seat: its profile must never be the agent's.
  const linked = { kind: "linked" as const, browser: "chrome", dataDir: DIR, profileDirectory: AGENT_FOLDER, profileName: null, profileEmail: null, witness: null };
  assert.deepEqual(codes(agentSeatProblems(seat(), DIR, linked, deps([CHROME, AGENT]))), ["native-profile"]);
  const linkedElsewhere = { ...linked, dataDir: "/elsewhere", profileDirectory: "Profile 1" };
  assert.deepEqual(agentSeatProblems(seat(), DIR, linkedElsewhere, deps([CHROME, AGENT])), []);
});

test("guard: a symlinked agent folder is refused (T9)", () => {
  assert.deepEqual(codes(agentSeatProblems(seat(), DIR, null, deps([CHROME, AGENT], { links: [AGENT] }))), ["agent-folder-symlink"]);
});

test("guard, on disk: a real symlink and realpath are seen by the default deps (T1, T9)", () => {
  const dir = freshProfile();
  const target = path.join(home, "elsewhere-profile");
  fs.mkdirSync(target, { recursive: true });
  fs.symlinkSync(target, path.join(dir, AGENT_FOLDER), process.platform === "win32" ? "junction" : "dir");
  const own = { kind: "own-folder" as const, browser: "chrome", path: target, createdBy: "chrome", witness: null };
  const d = { ...aseat.defaultAgentSeatDeps("/nonexistent-home"), exists: (p: string) => fs.existsSync(p) || p === CHROME || p.endsWith("Google Chrome.app") };
  const found = codes(agentSeatProblems(seat(), dir, own, { ...d, platform: "darwin" }));
  assert.ok(found.includes("agent-folder-symlink"), found.join());
  assert.ok(found.includes("user-seat-folder"), `the link resolves into the user seat: ${found.join()}`);
});

test("refusal messages name a fix command", () => {
  const all: Parameters<typeof agentSeatRefusalMessage>[0][] = [
    { code: "agent-folder-missing", path: AGENT },
    { code: "agent-folder-symlink", path: AGENT },
    { code: "brand-mismatch", createdBy: "chrome", browser: "brave" },
    { code: "browser-missing", browser: "chrome" },
    { code: "browser-not-isolatable", browser: "firefox" },
    { code: "user-seat-folder", path: AGENT, other: AGENT, relation: "equal" },
    { code: "native-profile", path: AGENT, other: "/n", relation: "inside" },
    { code: "path-absolute", path: "/x" },
    { code: "path-escapes", path: "../x" },
    { code: "path-not-fixed", path: "x" },
    { code: "origin-refused", origin: "*", reason: "too broad" },
    { code: "act-refused", origin: "https://a.example.com" },
    { code: "agent-seat-none" },
  ];
  for (const r of all) assert.ok(agentSeatRefusalMessage(r, "work", "work").length > 20, r.code);
});

// --- doctor rows (2.1) -----------------------------------------------------------

test("doctor: one warn row per agent-seat problem, with a fix; healthy seats stay quiet", async () => {
  const { agentSeatChecks: two } = await import("../src/doctor.js");
  const both = two([{ provider: "claude", name: "x", seat: null, agent: { seat: seat({ browser: "brave" }), refused: null } }], () => "/root/x", deps([BRAVE]));
  assert.deepEqual(both.map((c) => c.id), ["agent-seat-claude-x-brand-mismatch", "agent-seat-claude-x-agent-folder-missing"], "two problems, two rows");
  const { agentSeatChecks } = await import("../src/doctor.js");
  const ok = { seat: seat(), refused: null };
  const rows = [
    { provider: "claude" as const, name: "ok", seat: null, agent: ok },
    { provider: "claude" as const, name: "gone", seat: null, agent: ok },
    { provider: "codex" as const, name: "same", seat: { kind: "own-folder" as const, browser: "chrome", path: AGENT_FOLDER, createdBy: "chrome", witness: null }, agent: ok },
    { provider: "claude" as const, name: "bad", seat: null, agent: { seat: null, refused: { code: "path-absolute" as const, path: "/x" } } },
    { provider: "claude" as const, name: "none", seat: null, agent: { seat: null, refused: null } },
  ];
  const d = deps([CHROME, "/root/ok/agent-browser", "/root/same/agent-browser"]);
  const checks = agentSeatChecks(rows, (_p, name) => `/root/${name}`, d);
  assert.deepEqual(checks.map((c) => [c.id, c.status]), [
    ["agent-seat-claude-gone-agent-folder-missing", "warn"],
    ["agent-seat-codex-same-user-seat-folder", "warn"],
    ["agent-seat-claude-bad-path-absolute", "warn"],
  ]);
  assert.match(checks[0]!.fix ?? "", /^agent-nexus browser agent-seat open gone$/, "open makes a missing folder; new refuses while the record exists");
  assert.match(checks[1]!.fix ?? "", /agent-nexus browser agent-seat remove same --provider codex/);
  assert.match(checks[1]!.detail, /user seat/);
  assert.match(checks[2]!.fix ?? "", /agent-seat remove bad/);
});

// --- 2.3 launch plan (T4) ----------------------------------------------------------

const AUTOMATION = ["--remote-debugging-port", "--remote-debugging-pipe", "--enable-automation", "--headless", "--load-extension"];

test("planAgentSeatOpen: the agent folder, opened for a person, without automation (T4)", () => {
  const userSeat = { kind: "own-folder" as const, browser: "chrome", path: "browser", createdBy: "chrome", witness: null };
  for (const platform of ["darwin", "linux"] as const) {
    const d = deps(platform === "darwin" ? [CHROME, AGENT] : [AGENT], { platform });
    if (platform === "linux") d.which = ((b: string) => (b === "google-chrome" ? "/usr/bin/google-chrome" : null)) as never;
    const r = planAgentSeatOpen({ seat: seat(), profileDir: DIR, userSeat, url: "https://example.com", newWindow: true, deps: d });
    assert.ok(r.ok, JSON.stringify(r));
    if (!r.ok) continue;
    const args = r.plan.args;
    for (const flag of AUTOMATION) assert.ok(!args.some((a) => a.startsWith(flag)), `${platform}: ${flag}`);
    assert.ok(args.includes(`--user-data-dir=${AGENT}`), `${platform}: ${args.join(" ")}`);
    assert.ok(!args.includes(`--user-data-dir=${DIR}/browser`), "never the user seat's folder");
    assert.equal(args.filter((a) => a.startsWith("--user-data-dir=")).length, 1);
    assert.equal(r.folder, AGENT);
    assert.equal(args.at(-1), "https://example.com");
  }
});

test("planAgentSeatOpen refuses: no seat, a guard, a missing browser; creates a missing folder", () => {
  const d = deps([CHROME]);
  assert.deepEqual(planAgentSeatOpen({ seat: null, profileDir: DIR, userSeat: null, url: null, newWindow: false, deps: d }), { ok: false, refusal: { code: "agent-seat-none" } });
  const same = { kind: "own-folder" as const, browser: "chrome", path: AGENT_FOLDER, createdBy: "chrome", witness: null };
  const r1 = planAgentSeatOpen({ seat: seat(), profileDir: DIR, userSeat: same, url: null, newWindow: false, deps: deps([CHROME, AGENT]) });
  assert.equal(!r1.ok && r1.refusal.code, "user-seat-folder");
  const r2 = planAgentSeatOpen({ seat: seat(), profileDir: DIR, userSeat: null, url: null, newWindow: false, deps: deps([BRAVE, AGENT]) });
  assert.equal(!r2.ok && r2.refusal.code, "browser-missing");
  const r3 = planAgentSeatOpen({ seat: seat({ createdBy: null }), profileDir: DIR, userSeat: null, url: null, newWindow: false, deps: d });
  assert.ok(r3.ok);
  assert.equal(r3.ok && r3.createFolder, AGENT);
  assert.equal(r3.ok && r3.settle, "chrome");
  const r4 = planAgentSeatOpen({ seat: seat(), profileDir: DIR, userSeat: null, url: null, newWindow: false, deps: deps([CHROME, AGENT], { links: [AGENT] }) });
  assert.equal(!r4.ok && r4.refusal.code, "agent-folder-symlink");
});

test("recordAgentOpenAt: the first open settles the brand and records that a person opened it", () => {
  const dir = freshProfile();
  writeAgentSeatAt(dir, seat({ createdBy: null }));
  const now = new Date("2026-12-08T10:00:00.000Z");
  const s = recordAgentOpenAt(dir, "chrome", now);
  assert.equal(s.createdBy, "chrome");
  assert.equal(s.openedByUser, now.toISOString());
  assert.throws(() => recordAgentOpenAt(dir, "brave", now), /created by chrome/);
});

test("the lock file name is fixed beside the record (one driver, 3.3)", () => {
  assert.equal(AGENT_LOCK_FILE, "agent-browser.lock");
});

// --- review findings ---------------------------------------------------------------

test("guard: a missing agent folder under a linked account dir still meets the user seat's canonical path (review #6)", () => {
  const linkDir = "/link/claude/work";
  const realDir = "/real/claude/work";
  const own = { kind: "own-folder" as const, browser: "chrome", path: `${realDir}/${AGENT_FOLDER}`, createdBy: "chrome", witness: null };
  // Neither agent-browser exists; only the account dir resolves, through the link.
  const d = deps([CHROME], { real: { [linkDir]: realDir, [realDir]: realDir } });
  assert.deepEqual(codes(agentSeatProblems(seat(), linkDir, own, d)), ["agent-folder-missing", "user-seat-folder"]);
});

test("writer: a leftover pid-named temp file with mode 0644 never widens the record (review #9)", { skip: process.platform === "win32" }, () => {
  const dir = freshProfile();
  const planted = `${agentSeatFileIn(dir)}.${process.pid}.tmp`;
  fs.writeFileSync(planted, "planted", { mode: 0o644 });
  fs.chmodSync(planted, 0o644);
  writeAgentSeatAt(dir, seat());
  assert.equal(fs.statSync(agentSeatFileIn(dir)).mode & 0o777, 0o600);
});

test("writer: a failed rename leaves no temp file behind (review #9)", async () => {
  const dir = freshProfile();
  const { syncBuiltinESMExports } = await import("node:module");
  const real = fs.renameSync;
  const cjs = (await import("node:module")).createRequire(import.meta.url)("node:fs") as typeof fs;
  cjs.renameSync = (() => {
    throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
  }) as typeof fs.renameSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => writeAgentSeatAt(dir, seat()), /EXDEV/);
  } finally {
    cjs.renameSync = real;
    syncBuiltinESMExports();
  }
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);
});
