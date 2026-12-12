// The read-only account tools on the stdio MCP server (accounts_list,
// accounts_pick). Council verdict: read-only only — no tool here switches a
// profile, moves a session or writes state. The negative tests are the point:
// no credential, env value, config-dir path or command line leaves, nothing
// under the state root changes, bad input is refused, and the link gate holds.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { ACCOUNT_KEYS, FULLEST_KEYS, PICK_KEYS, scrubCommands, scrubPaths, type AccountsDeps } from "../src/link/accounts.js";
import { resolveForDir } from "../src/dir-resolve.js";
import type { LimitsReport } from "../src/link/limits.js";
import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";

const T0 = Date.parse("2026-12-07T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
// Built in pieces so the source itself carries no credential-shaped literal.
const TOKEN = ["sk", "ant", "oat01", "A".repeat(60)].join("-");
const HOME = path.join(path.sep === "\\" ? "C:\\" : "/", "Users", "someone");
const ROOT = path.join(HOME, ".agent-switch");
const CONFIG = path.join(ROOT, "claude", "work", "config");

function report(): LimitsReport {
  return {
    v: 1,
    at: iso(T0),
    accounts: [
      {
        id: "claude/home", provider: "claude", name: "home", disabled: false, usable: false,
        why: `stale: token ${TOKEN} in ${CONFIG}`, stale: true, observedAt: iso(T0 - 45 * 60_000), thresholdPct: 95,
        windows: [{ key: "five_hour", fill: 12, resetsAt: iso(T0 + 3_600_000), resetPassed: false, burnPerHour: null, etaFull: null }],
      },
      {
        id: "claude/work", provider: "claude", name: "work", disabled: false, usable: true,
        why: null, stale: false, observedAt: iso(T0 - 2 * 60_000), thresholdPct: 95,
        windows: [
          { key: "five_hour", fill: 40, resetsAt: iso(T0 + 2 * 3_600_000), resetPassed: false, burnPerHour: 3, etaFull: 18 },
          { key: "seven_day", fill: 70, resetsAt: iso(T0 + 48 * 3_600_000), resetPassed: false, burnPerHour: 1, etaFull: 25 },
        ],
      },
      {
        id: "codex/cx", provider: "codex", name: "cx", disabled: true, usable: false,
        why: "disabled", stale: false, observedAt: null, thresholdPct: 95, windows: [],
      },
    ],
  };
}

function accounts(over: Partial<AccountsDeps> = {}): AccountsDeps {
  return {
    limits: (p) => {
      const r = report();
      return { ...r, accounts: r.accounts.filter((a) => !p || a.provider === p) };
    },
    active: (p) => (p === "claude" ? "work" : null),
    names: (p) => (p === "claude" ? ["home", "work"] : p === "codex" ? ["cx"] : []),
    resolve: (_p, exclude) => ({
      name: exclude.includes("work") ? "home" : "work",
      why: [
        `Rule: folder ${path.join(HOME, "projects", "x")} → claude/work`,
        `Skipped claude/home: usage checked 45 min ago (too old to trust)`,
        `Picked claude/work (12.3 %/h) · config ${CONFIG} · ${TOKEN}`,
        "C:\\Users\\otherperson\\secret-place is a windows path",
      ],
      note: `note with ${TOKEN}`,
    }),
    home: HOME,
    root: ROOT,
    now: () => T0,
    ...over,
  };
}

function deps(over: Partial<McpDeps> = {}): McpDeps {
  const store = new RequestStore(fs.mkdtempSync(path.join(os.tmpdir(), "asw-acc-")), () => T0);
  return {
    version: "9.9.9",
    now: () => T0,
    enabled: () => true,
    status: () => ({}),
    limits: () => report(),
    whoami: () => ({ account: "claude/work", session: null, source: "CLAUDE_CONFIG_DIR" }),
    store: () => store,
    request: () => assert.fail("no account tool raises a request"),
    decide: () => assert.fail("no account tool decides a request"),
    accounts: accounts(),
    ...over,
  };
}

type Res = { result: { isError: boolean; structuredContent: any; content: { text: string }[] } };
const call = (h: (m: Rpc) => unknown, name: string, args: Record<string, unknown> = {}) =>
  h({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name, arguments: args } }) as Res;
const listed = (h: (m: Rpc) => unknown) => (h({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as any).result.tools as any[];

const FORBIDDEN_KEY = /token|credential|secret|env|config|dir|path|command|argv|email|identity|login/i;

test("accounts_list: one allowlisted row per account — active, usable, fullest window and its reset, staleness, data age", () => {
  const h = createMcpHandler(deps());
  const r = call(h, "accounts_list");
  assert.equal(r.result.isError, false);
  const rows = r.result.structuredContent.accounts as any[];
  assert.deepEqual(rows.map((a) => a.id), ["claude/home", "claude/work", "codex/cx"]);
  const work = rows.find((a) => a.id === "claude/work");
  assert.deepEqual(work, {
    id: "claude/work", provider: "claude", name: "work", disabled: false, active: true, usable: true,
    fullest: { window: "seven_day", fill: 70, resetsAt: iso(T0 + 48 * 3_600_000) },
    stale: false, observedAt: iso(T0 - 2 * 60_000), ageMin: 2,
  });
  const home = rows.find((a) => a.id === "claude/home");
  assert.equal(home.active, false);
  assert.equal(home.stale, true);
  assert.equal(home.ageMin, 45);
  const cx = rows.find((a) => a.id === "codex/cx");
  assert.equal(cx.fullest, null, "no readout → no headroom, not a made-up one");
  assert.equal(cx.observedAt, null);
  assert.equal(cx.ageMin, null);
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), [...ACCOUNT_KEYS].sort());
  const codexOnly = call(h, "accounts_list", { provider: "codex" }).result.structuredContent.accounts;
  assert.deepEqual(codexOnly.map((a: any) => a.id), ["codex/cx"]);
});

test("accounts_pick: the dir --json choice without configDir; why is masked and holds no absolute path", () => {
  let seen: string[] | null = null;
  const h = createMcpHandler(deps({ accounts: accounts({ resolve: (p, ex) => ((seen = ex), accounts().resolve(p, ex)) }) }));
  const r = call(h, "accounts_pick", { provider: "claude", exclude: ["work"] });
  assert.equal(r.result.isError, false, r.result.content[0].text);
  const out = r.result.structuredContent;
  assert.deepEqual(seen, ["work"]);
  assert.deepEqual(Object.keys(out).sort(), [...PICK_KEYS].sort());
  assert.equal(out.profile, "claude/home");
  assert.equal(out.blocked, null);
  assert.equal(out.observedAt, iso(T0 - 45 * 60_000), "the age of the picked account's data");
  assert.equal(out.ageMin, 45);
  assert.equal("configDir" in out, false);
  assert.equal(out.why[0], `Rule: folder ~${path.sep}projects${path.sep}x → claude/work`, "a home path is shown from ~");
  assert.match(out.why[1], /^Skipped claude\/home: usage checked 45 min ago/);
  assert.match(out.why[2], /^Picked claude\/work \(12\.3 %\/h\)/, "provider/name and %/h survive the scrub");
  const text = JSON.stringify(out);
  for (const leak of [TOKEN, "sk-ant", CONFIG, ROOT, HOME, ".agent-switch", "C:\\Users", "secret-place"]) assert.equal(text.includes(leak), false, `leaked ${leak}`);
  assert.match(out.why[2], /config <path>/, "a path under the state root is withheld, not shown from ~");
  assert.equal(out.note.includes("sk-ant"), false);
});

test("accounts_pick: a refused folder rule is reported as blocked, the profile is null", () => {
  const h = createMcpHandler(
    deps({
      accounts: accounts({
        resolve: () => ({
          name: null,
          why: [`Rule: folder /var/folders/xy/proj → claude/gone`, "Refused: claude/gone no longer exists — bind the folder anew"],
          blocked: `claude/gone no longer exists — bind the folder anew (agent-switch map) at /var/folders/xy/proj`,
        }),
      }),
    }),
  );
  const out = call(h, "accounts_pick", { provider: "claude" }).result.structuredContent;
  assert.equal(out.profile, null);
  assert.match(out.blocked, /^claude\/gone no longer exists/);
  assert.equal(out.note, null);
  assert.equal(out.observedAt, null);
  assert.equal(JSON.stringify(out).includes("/var/folders"), false);
});

test("token egress: neither tool's JSON-RPC answer carries a token, an env value, a config dir or a home path", () => {
  const prev = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = TOKEN;
  try {
    const h = createMcpHandler(deps());
    for (const [name, args] of [["accounts_list", {}], ["accounts_list", { provider: "claude" }], ["accounts_pick", { provider: "claude" }]] as const) {
      const raw = JSON.stringify(h({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } }));
      for (const leak of ["sk-ant", "OAUTH", "oauth", CONFIG, ROOT, JSON.stringify(HOME).slice(1, -1)]) assert.equal(raw.includes(leak), false, `${name} leaked ${leak}`);
    }
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = prev;
  }
});

test("the declared outputs hold no field that could carry a credential, env value, path or command line", () => {
  assert.deepEqual([...ACCOUNT_KEYS], ["id", "provider", "name", "disabled", "active", "usable", "fullest", "stale", "observedAt", "ageMin"]);
  assert.deepEqual([...FULLEST_KEYS], ["window", "fill", "resetsAt"]);
  assert.deepEqual([...PICK_KEYS], ["profile", "why", "blocked", "note", "observedAt", "ageMin"]);
  for (const k of [...ACCOUNT_KEYS, ...FULLEST_KEYS, ...PICK_KEYS]) assert.doesNotMatch(k, FORBIDDEN_KEY, k);
  const h = createMcpHandler(deps());
  for (const t of listed(h).filter((x) => x.name.startsWith("accounts_"))) {
    for (const k of Object.keys(t.inputSchema.properties)) assert.doesNotMatch(k, FORBIDDEN_KEY, `${t.name} input ${k}`);
  }
});

test("both tools are read-only with all four hints and closed input schemas; the only writers stay switch_request and switch_decide", () => {
  const tools = listed(createMcpHandler(deps()));
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  for (const n of ["accounts_list", "accounts_pick"]) {
    assert.deepEqual(byName[n].annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, n);
    assert.equal(byName[n].inputSchema.additionalProperties, false, n);
    assert.deepEqual(byName[n].inputSchema.properties.provider.enum, ["claude", "codex", "antigravity"], n);
  }
  assert.deepEqual(byName.accounts_pick.inputSchema.required, ["provider"]);
  assert.equal(byName.accounts_pick.inputSchema.properties.exclude.type, "array");
  assert.match(byName.accounts_pick.description, /folder/i, "the description says folder rules follow the server's working folder");
  assert.deepEqual(tools.filter((t) => t.annotations.readOnlyHint !== true).map((t) => t.name).sort(), ["switch_decide", "switch_request"]);
  assert.equal(tools.some((t) => /use|handoff|activate|switch_to/.test(t.name)), false, "no acting account tool");
});

test("bad input is refused: unknown or missing provider, an exclude that is no profile name, a path or not a list", () => {
  let resolved = 0;
  const h = createMcpHandler(deps({ accounts: accounts({ resolve: (p, ex) => (resolved++, accounts().resolve(p, ex)) }) }));
  const bad: [string, Record<string, unknown>][] = [
    ["accounts_list", { provider: "gemini" }],
    ["accounts_list", { provider: 3 }],
    ["accounts_pick", {}],
    ["accounts_pick", { provider: "../claude" }],
    ["accounts_pick", { provider: "claude", exclude: ["nobody"] }],
    ["accounts_pick", { provider: "claude", exclude: ["../x"] }],
    ["accounts_pick", { provider: "claude", exclude: ["/etc"] }],
    ["accounts_pick", { provider: "claude", exclude: ["cx"] }],
    ["accounts_pick", { provider: "claude", exclude: "work" }],
    ["accounts_pick", { provider: "claude", exclude: [3] }],
  ];
  for (const [name, args] of bad) {
    const r = call(h, name, args).result;
    assert.equal(r.isError, true, `${name} ${JSON.stringify(args)}`);
    assert.ok(r.content[0].text.length < 300, "the echo is short");
  }
  assert.equal(resolved, 0, "nothing is resolved for refused input");
  // Unknown keys are ignored, as on every other tool of this server.
  const r = call(h, "accounts_pick", { provider: "claude", configDir: "/etc", extra: 1 }).result;
  assert.equal(r.isError, false);
  assert.equal("configDir" in r.structuredContent, false);
});

test("with the link off: neither account tool is listed and a call is refused", () => {
  let touched = 0;
  const spy = accounts({ limits: () => (touched++, report()), resolve: () => (touched++, { name: null, why: [] }) });
  const h = createMcpHandler(deps({ enabled: () => false, accounts: spy }));
  assert.deepEqual(listed(h), []);
  for (const [name, args] of [["accounts_list", {}], ["accounts_pick", { provider: "claude" }]] as const) {
    const r = call(h, name, args).result;
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /link is off/);
  }
  assert.equal(touched, 0);
});

test("scrubPaths: a home prefix becomes ~, any other absolute path is withheld, provider/name and %/h stay", () => {
  assert.equal(scrubPaths(`folder ${path.join(HOME, "p")} ok`, HOME), `folder ~${path.sep}p ok`);
  assert.equal(scrubPaths("folder /var/folders/a b", HOME), "folder <path> b");
  assert.equal(scrubPaths("at C:\\Users\\x\\y.", HOME), "at <path>");
  assert.equal(scrubPaths("(/tmp/x)", HOME), "(<path>)");
  assert.equal(scrubPaths("Picked claude/work (3.1 %/h) · ~/p", HOME), "Picked claude/work (3.1 %/h) · ~/p");
  assert.equal(scrubPaths(`${HOME}x is not home`, HOME), "<path> is not home");
  assert.equal(scrubPaths(`dir ${path.join(ROOT, "claude", "w", "config")} here`, HOME, ROOT), "dir <path> here", "the state root is withheld before ~ applies");
});

// ---- the built server over real stdio, on a throw-away state root ------------------------------------

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      const rel = path.relative(root, p);
      if (e.isDirectory()) {
        out[rel + path.sep] = "dir";
        walk(p);
      } else out[rel] = `${crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex")}@${fs.statSync(p).mtimeMs}`;
    }
  };
  walk(root);
  return out;
}

function profile(home: string, provider: string, name: string, usage?: { five: number; week: number; at: number }) {
  const cfg = path.join(home, provider, name, "config");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "person@example.com" }, primaryApiKey: TOKEN }));
  fs.writeFileSync(path.join(cfg, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: TOKEN } }));
  fs.writeFileSync(path.join(cfg, "auth.json"), JSON.stringify({ tokens: { access_token: TOKEN }, OPENAI_API_KEY: TOKEN }));
  if (usage) {
    const windows = [
      { key: "five_hour", label: "5h", utilization: usage.five, resetsAt: iso(usage.at + 3 * 3_600_000) },
      { key: "seven_day", label: "7d", utilization: usage.week, resetsAt: iso(usage.at + 72 * 3_600_000) },
    ];
    fs.writeFileSync(path.join(home, provider, name, "usage-latest.json"), JSON.stringify({ windows, routines: null, capturedAt: iso(usage.at) }));
  }
  return cfg;
}

async function serve(home: string, cwd: string, lines: object[]): Promise<{ msgs: any[]; raw: string }> {
  const env = { ...process.env, AGENT_SWITCH_HOME: home, CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", AGENT_SWITCH_HOST_PANE: "", CLAUDE_CODE_OAUTH_TOKEN: TOKEN, ANTHROPIC_API_KEY: TOKEN };
  const child = spawn(process.execPath, [CLI, "mcp", "serve"], { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  let raw = "";
  child.stdout.on("data", (b) => (raw += b));
  for (const l of lines) child.stdin.write(JSON.stringify(l) + "\n");
  child.stdin.end();
  await new Promise((r) => child.on("close", r));
  return { raw, msgs: raw.trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) };
}

test("`mcp serve`: every read-only tool, the account tools included, changes nothing under the state root and leaks no token or path", gate, async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-acc-home-")));
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-acc-proj-")));
  const now = Date.now();
  const workCfg = profile(home, "claude", "work", { five: 20, week: 30, at: now - 60_000 });
  profile(home, "claude", "home", { five: 60, week: 80, at: now - 60_000 });
  profile(home, "codex", "cx");
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ active: { claude: "home", codex: "cx", antigravity: null }, linkAutoConnect: true, linkAutoConnectChosen: true }));
  // A folder rule for the server's working folder that cannot be served: codex refuses.
  fs.writeFileSync(path.join(home, "mappings.json"), JSON.stringify({ mappings: { [proj]: { codex: "gone" } } }));

  const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name: "test" }, capabilities: {} } };
  const warm = await serve(home, proj, [init, { jsonrpc: "2.0", id: 2, method: "tools/list" }]);
  const tools = warm.msgs[1].result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
  assert.ok(tools.some((t) => t.name === "accounts_list") && tools.some((t) => t.name === "accounts_pick"));
  const reads = tools.filter((t) => t.annotations.readOnlyHint);
  const argsFor: Record<string, object[]> = {
    accounts_list: [{}, { provider: "claude" }],
    accounts_pick: [{ provider: "claude" }, { provider: "claude", exclude: ["work"] }, { provider: "codex" }],
    switch_status: [{ id: "0".repeat(16) }],
    switch_list: [{ all: true }],
  };
  const before = tree(home);
  let id = 10;
  const calls = reads.flatMap((t) => (argsFor[t.name] ?? [{}]).map((a) => ({ jsonrpc: "2.0", id: id++, method: "tools/call", params: { name: t.name, arguments: a } })));
  const { msgs, raw } = await serve(home, proj, [init, ...calls]);
  assert.deepEqual(tree(home), before, "no file under the state root was created, changed or removed");
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8")).active.claude, "home", "the active profile did not move");

  const byId = Object.fromEntries(msgs.map((m) => [m.id, m]));
  const pickIds = calls.filter((c) => c.params.name === "accounts_pick").map((c) => c.id);
  const [plain, excluded, codex] = pickIds.map((i) => byId[i].result);
  assert.equal(plain.isError, false, plain.content[0].text);
  assert.equal(plain.structuredContent.profile, "claude/work", "the most headroom wins, as with `dir --json`");
  assert.equal(typeof plain.structuredContent.ageMin, "number");
  assert.equal(excluded.structuredContent.profile, "claude/home");
  assert.equal(codex.structuredContent.profile, null);
  assert.match(codex.structuredContent.blocked, /codex\/gone no longer exists/);
  const list = byId[calls.find((c) => c.params.name === "accounts_list")!.id].result.structuredContent.accounts;
  assert.deepEqual(list.map((a: any) => [a.id, a.active]), [["claude/home", true], ["claude/work", false], ["codex/cx", true]]);

  const accountText = calls.filter((c) => c.params.name.startsWith("accounts_")).map((c) => JSON.stringify(byId[c.id])).join("\n");
  for (const leak of ["sk-ant", "OAUTH", "oauth", "person@example.com", workCfg, home, proj, JSON.stringify(home).slice(1, -1)]) {
    assert.equal(accountText.includes(leak), false, `account tools leaked ${leak}`);
  }
  assert.equal(raw.includes("sk-ant"), false, "no tool answer carries the token");
});

// ---- review findings (2026-12-07): each reproduced red first ----------------------------------------

test("accounts_pick: an excluded profile is never recommended, even when the resolver falls back to it", () => {
  // Finding 1 (defence in depth): a resolver that still answers the excluded active profile.
  const h = createMcpHandler(deps({ accounts: accounts({ resolve: () => ({ name: "work", why: ["Using the active profile claude/work"] }) }) }));
  const out = call(h, "accounts_pick", { provider: "claude", exclude: ["work"] }).result.structuredContent;
  assert.equal(out.profile, null, "the excluded profile came back");
  assert.equal(out.observedAt, null);
  assert.ok(out.why.some((w: string) => /excluded/.test(w)), "the answer says why nothing was picked");
});

test("accounts_pick: with no rule and no fresh usage the real resolver does not fall back to an excluded active profile", () => {
  const h = createMcpHandler(
    deps({
      accounts: accounts({
        resolve: (p, exclude) =>
          resolveForDir({
            providerId: p,
            mapping: null,
            names: ["home", "work"],
            active: "work",
            exists: () => true,
            signedIn: () => true,
            disabled: (n) => exclude.includes(n),
            pool: () => null,
            usage: () => ({ snapshot: null, capturedMs: null }),
            now: T0,
          }),
      }),
    }),
  );
  assert.equal(call(h, "accounts_pick", { provider: "claude" }).result.structuredContent.profile, "claude/work", "sanity: without exclusion the active profile is the fallback");
  assert.notEqual(call(h, "accounts_pick", { provider: "claude", exclude: ["work"] }).result.structuredContent.profile, "claude/work");
});

test("scrubPaths: a folder inside a config dir is withheld even when it already arrives from ~ (POSIX)", () => {
  const home = "/Users/someone";
  const root = "/Users/someone/.agent-switch";
  for (const p of [`${root}/claude/work/config/proj`, `~/.agent-switch/claude/work/config/proj`]) {
    const out = scrubPaths(`Rule: folder ${p} → claude/work`, home, root, "darwin");
    assert.equal(out, "Rule: folder <path> → claude/work", p);
  }
  // A home path that is not the state root still reads from ~.
  assert.equal(scrubPaths("folder /Users/someone/projects/x ok", home, root, "linux"), "folder ~/projects/x ok");
  assert.equal(scrubPaths("folder ~/projects/x ok", home, root, "linux"), "folder ~/projects/x ok");
  // POSIX paths are case-sensitive: a differently cased root is a different folder, still not shown raw.
  assert.equal(scrubPaths("folder /users/SOMEONE/.agent-switch/x ok", home, root, "linux"), "folder <path> ok");
});

test("scrubPaths: Windows drive-letter case, separators and the ~ form never defeat the state-root check", () => {
  const home = "C:\\Users\\Someone";
  const root = "C:\\Users\\Someone\\.agent-switch";
  const inside = [
    "c:\\users\\someone\\.agent-switch\\claude\\work\\config\\proj",
    "C:/Users/Someone/.agent-switch/claude/work/config/proj",
    "C:\\USERS\\SOMEONE\\.Agent-Switch\\claude\\work\\config",
    "~\\.agent-switch\\claude\\work\\config\\proj",
    "~/.agent-switch/claude/work/config/proj",
  ];
  for (const p of inside) {
    const out = scrubPaths(`Rule: folder ${p} → claude/work`, home, root, "win32");
    assert.equal(out, "Rule: folder <path> → claude/work", p);
    assert.doesNotMatch(out, /agent-switch|config/i, p);
  }
  assert.equal(scrubPaths("folder c:\\users\\someone\\projects\\x ok", home, root, "win32"), "folder ~\\projects\\x ok");
  // The root given with a trailing separator behaves the same.
  assert.equal(scrubPaths(`at ${inside[0]}`, home, root + "\\", "win32"), "at <path>");
});

test("accounts_pick: the platform reaches the scrub — a lower-case drive letter on win32 does not leak a config dir", () => {
  const h = createMcpHandler(
    deps({
      accounts: accounts({
        home: "C:\\Users\\Someone",
        // The state root as an env var spelled it: same folder, other case.
        root: "c:\\users\\someone\\.agent-switch",
        platform: "win32",
        resolve: () => ({ name: "work", why: ["Rule: folder C:\\Users\\Someone\\.agent-switch\\claude\\work\\config\\p → claude/work"] }),
      }),
    }),
  );
  const out = call(h, "accounts_pick", { provider: "claude" }).result.structuredContent;
  assert.equal(out.why[0], "Rule: folder <path> → claude/work");
  assert.equal(JSON.stringify(out).includes("agent-switch"), false);
});

/** Every resolver message that names a command, reached through the real resolver. */
function commandScenarios(): { label: string; r: ReturnType<typeof resolveForDir> }[] {
  const base = {
    providerId: "codex" as const,
    active: "a",
    exists: (n: string) => n !== "gone",
    signedIn: () => true,
    pool: (id: string) => (id === "empty" ? { id, name: "Empty", members: ["claude/x"], createdAt: "" } : id === "stale" ? { id, name: "Stale", members: ["codex/a"], createdAt: "" } : null),
    usage: () => ({ snapshot: null, capturedMs: null }),
    now: T0,
  };
  return [
    { label: "pool gone", r: resolveForDir({ ...base, mapping: { path: "/p", name: "pool:gone" } }) },
    { label: "pool without the provider", r: resolveForDir({ ...base, mapping: { path: "/p", name: "pool:empty" } }) },
    { label: "pool without fresh usage", r: resolveForDir({ ...base, mapping: { path: "/p", name: "pool:stale" } }) },
    { label: "rule to a missing profile", r: resolveForDir({ ...base, mapping: { path: "/p", name: "gone" } }) },
    { label: "rule to a disabled profile", r: resolveForDir({ ...base, mapping: { path: "/p", name: "a" }, disabled: (n) => n === "a" }) },
    { label: "fill without a preferred account", r: resolveForDir({ ...base, mapping: null, active: null, names: ["a"], strategy: "fill" }) },
  ];
}

test("accounts_pick: no answer carries a command line — every resolver message that names one is neutralised", () => {
  const scenarios = commandScenarios();
  const seen = scenarios.flatMap((s) => [...s.r.why, s.r.blocked ?? "", s.r.note ?? ""]).join("\n");
  assert.match(seen, /agent-switch enable a --provider codex/, "sanity: the scenarios do reach command lines");
  for (const { label, r } of scenarios) {
    const h = createMcpHandler(deps({ accounts: accounts({ resolve: () => r }) }));
    const out = call(h, "accounts_pick", { provider: "codex" }).result;
    const text = JSON.stringify(out);
    assert.doesNotMatch(text, /agent-switch|--provider|`/, `${label}: ${text}`);
    assert.match(text, /Agent Switch/, `${label}: the pointer to the app survives`);
  }
});

test("scrubCommands: every agent-switch command literal in the resolver's source is neutralised", () => {
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/dir-resolve.ts"), "utf8").replace(/\r\n/g, "\n");
  // String and template literals in code (not the header comment) that name a command.
  const literals = [...src.matchAll(/(["`])((?:(?!\1)[^\\\n]|\\.)*agent-switch(?:(?!\1)[^\\\n]|\\.)*)\1/g)].map((m) => m[2].replace(/\$\{[^}]*\}/g, "x"));
  assert.ok(literals.length >= 6, `found only ${literals.length} command literals`);
  for (const l of literals) assert.doesNotMatch(scrubCommands(l), /agent-switch|--provider/, l);
  assert.equal(scrubCommands("keep one running (agent-switch service install)"), "keep one running (see Agent Switch)");
  assert.equal(scrubCommands("add one with agent-switch pool add"), "add one with Agent Switch");
  assert.equal(scrubCommands("turn it back on (`agent-switch enable a --provider codex`) or change the rule"), "turn it back on (see Agent Switch) or change the rule");
  assert.equal(scrubCommands("Picked claude/work (12.3 %/h)"), "Picked claude/work (12.3 %/h)", "ordinary parentheses stay");
});

test("accounts_pick: a rejected exclude entry is never echoed — the error names its index only", () => {
  const h = createMcpHandler(deps());
  for (const bad of [TOKEN, "short-secret-ish", "../x"]) {
    const r = call(h, "accounts_pick", { provider: "claude", exclude: ["home", bad] }).result;
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text.includes(bad), false, `echoed ${bad}`);
    assert.equal(r.content[0].text.includes("sk-ant"), false);
    assert.match(r.content[0].text, /exclude\[1\]/);
  }
});

test("the MCP error path masks credentials in any error text, like a successful answer", () => {
  const h = createMcpHandler(deps({ accounts: accounts({ resolve: () => { throw new Error(`resolver broke near ${TOKEN}`); } }) }));
  const r = call(h, "accounts_pick", { provider: "claude" }).result;
  assert.equal(r.isError, true);
  assert.equal(r.content[0].text.includes("sk-ant"), false, r.content[0].text);
  assert.match(r.content[0].text, /resolver broke/);
});
