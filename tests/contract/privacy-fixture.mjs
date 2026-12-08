// Shared fixture of the privacy contract tests (road-to-privacy-that-holds-in-every-product
// Phase 3): isolated homes per person, synthetic canaries, the products' CLIs run
// against one home, and a search for canaries in outputs, files and Git objects.
//
// Not a test file itself: the privacy-*.test.mjs files import it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PRODUCTS } from "../../scripts/products.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const cli = (module) => path.join(ROOT, "apps", module, "dist", "index.js");
export const ALL = ["agent-switch", "agent-nexus"];
/** The products a test covers alone: CI runs the contract step once per module. */
export const MODULES = process.env.CONTRACT_MODULE ? [process.env.CONTRACT_MODULE] : ALL;
/** Skip reason for a test that needs both products' builds: a single-module run (an install
 *  of one product) has no second product to start. False when both are in play. */
export const BOTH_SKIP = process.env.CONTRACT_MODULE ? `CONTRACT_MODULE=${process.env.CONTRACT_MODULE}: a single-product run, there is no second product here` : false;

// What a product may call outside its own files, replaced by failing stand-ins:
// service managers, keychains, the GUI opener, and the agents themselves.
const BLOCKED = ["launchctl", "systemctl", "schtasks", "security", "secret-tool", "osascript", "open", "xdg-open", "claude", "codex", "agy", "gh", "tmux"];
const isolations = Object.values(PRODUCTS).map((p) => p.isolation);
const STRIP = new RegExp(`^(${["CLAUDE", "CODEX", "ANTIGRAVITY", ...isolations.flatMap((i) => i.stripEnv)].join("|")})`);
const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), "privacy-guard.mjs");
export const SESSION = "11111111-2222-4333-8444-555555555555";

/** A token-shaped canary. Built from parts at run time, so no file of the
 *  repository holds a credential-shaped string in one piece. */
const tokenShaped = (tag) => ["sk", "ant", "oat01", `${tag}${randomBytes(18).toString("hex")}`].join("-");

/** One person's synthetic canaries. `name`, `pool` and `org` go where the products
 *  allow only plain names; `token`, `note` and `subject` carry the private text. */
export function canaries(person) {
  const id = randomBytes(5).toString("hex");
  return {
    person,
    name: `cn${person}${id}`,
    pool: `pool${person}${id}`,
    org: `org${person}${id}`,
    token: tokenShaped(person),
    note: `private note of ${person} ${randomBytes(8).toString("hex")}`,
    subject: `Mail subject for ${person} ${randomBytes(8).toString("hex")}`,
    mail: `box${person}${id}@example.com`,
  };
}
/** Every string of a canary set that must not travel. */
export const secrets = (c) => [c.name, c.pool, c.org, c.token, c.note, c.subject, c.mail];

/** A fresh, isolated home: its own HOME, USERPROFILE, XDG folders, state folder,
 *  temp folder (outside the home) and Git config, failing stand-ins first on the
 *  search path, and no variable that points at a real installation. */
export function makeHome(t, person) {
  // A short base: the products may open unix sockets below it.
  const base = fs.mkdtempSync(path.join(process.platform === "win32" ? os.tmpdir() : "/tmp", `pv${person}-`));
  t?.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const tmp = path.join(base, "tmp");
  const bin = path.join(base, "bin");
  const probe = path.join(base, "system");
  const state = path.join(home, ".agent-switch");
  for (const d of [home, tmp, bin, probe, state]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(probe, ".agent-platform-test-isolated"), "");
  const calls = path.join(base, "blocked.log");
  for (const tool of BLOCKED) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\necho ${tool} >> '${calls}'\nexit 97\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, `${tool}.cmd`), `@echo ${tool}>> "${calls}"\r\n@exit /b 97\r\n`);
  }
  const gitconfig = path.join(base, "gitconfig");
  fs.writeFileSync(gitconfig, `[user]\n\tname = ${person}\n\temail = ${person}@example.com\n[init]\n\tdefaultBranch = main\n`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !STRIP.test(k)));
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"),
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_DATA_HOME: path.join(home, ".local", "share"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_RUNTIME_DIR: path.join(base, "run"),
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    ...Object.fromEntries(isolations.flatMap((i) => Object.entries(i.stateEnv).map(([name, folder]) => [name, path.join(home, folder)]))),
    ...Object.fromEntries(isolations.flatMap((i) => i.socketEnv.map((name) => [name, `pv-${person}-${process.pid}`]))),
    AGENT_PLATFORM_PROBE_ROOT: probe,
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
    // No product starts the desktop app or the sign-in window from a test.
    AGENT_NEXUS_APP_SIGNIN: "off",
    // No network, and a log of every file each product process opens.
    NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(GUARD).href}`.trim(),
    PRIVACY_FS_LOG: path.join(base, "reads.log"),
    PRIVACY_NET_LOG: path.join(base, "network.log"),
    [pathKey]: `${bin}${path.delimiter}${env[pathKey] ?? ""}`,
  });
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 });
  return { person, base, home, tmp, state, env, calls };
}

/** The files the products opened as `h` since the last call (and forget them). */
export function takeReads(h) {
  const file = h.env.PRIVACY_FS_LOG;
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
    fs.rmSync(file);
  } catch {
    /* nothing opened yet */
  }
  return [...new Set(text.split("\n").filter(Boolean).map((f) => path.resolve(f)))];
}

/** The hosts a product tried to reach as `h` (all refused). */
export function networkTries(h) {
  try {
    return fs.readFileSync(h.env.PRIVACY_NET_LOG, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/** A Claude profile seeded the way the products find one: its own config folder
 *  with a login file. `secret` goes into the login file as that profile's credential. */
export function seedProfile(h, name, { email = `${h.person}@example.com`, secret = null, provider = "claude" } = {}) {
  const config = path.join(h.state, provider, name, "config");
  fs.mkdirSync(config, { recursive: true });
  if (provider === "claude") {
    fs.writeFileSync(path.join(config, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
    if (secret) fs.writeFileSync(path.join(config, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: secret, refreshToken: secret, expiresAt: Date.now() + 3_600_000 } }));
  } else {
    fs.writeFileSync(path.join(config, "auth.json"), JSON.stringify(secret ? { tokens: { access_token: secret } } : {}));
  }
  return config;
}

/** A Claude transcript in a profile: a summary line, a user turn and an answer. */
export function seedTranscript(config, { cwd, lines, session = SESSION, project = "-work-repo" }) {
  const dir = path.join(config, "projects", project);
  fs.mkdirSync(dir, { recursive: true });
  const at = (n) => new Date(Date.now() - (10 - n) * 1000).toISOString();
  const rows = [
    { type: "summary", summary: lines.summary, leafUuid: "u2" },
    { type: "user", uuid: "u1", parentUuid: null, sessionId: session, cwd, timestamp: at(1), message: { role: "user", content: [{ type: "text", text: lines.user }] } },
    { type: "assistant", uuid: "u2", parentUuid: "u1", sessionId: session, cwd, timestamp: at(2), message: { role: "assistant", model: "claude-test", content: [{ type: "text", text: lines.answer }] } },
  ];
  const file = path.join(dir, `${session}.jsonl`);
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return file;
}

/** A Git repository with one commit, as a person works in it. */
export function makeRepo(h, name = "repo") {
  const repo = path.join(h.base, name);
  fs.mkdirSync(repo, { recursive: true });
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: repo, env: h.env, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
  };
  git("init", "-q");
  fs.writeFileSync(path.join(repo, "README.md"), `# ${h.person}'s project\n`);
  git("add", "README.md");
  git("commit", "-q", "-m", "init");
  return { repo, git };
}

/** Run one product's CLI as the person of `h`. Never throws: a refused command
 *  still shows what it printed. */
export function run(h, module, args, { cwd = h.home, input, timeout = 20_000, env = {} } = {}) {
  assert.ok(fs.existsSync(cli(module)), `${module} is not built: ${cli(module)}`);
  const r = spawnSync(process.execPath, [cli(module), ...args], { cwd, env: { ...h.env, ...env }, input, encoding: "utf8", timeout });
  return { args: `${module} ${args.join(" ")}`, status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The commands a person runs day to day that read the shared state: profiles,
 *  status, sessions, notifications, activity, routing and limits. Read-only. */
export function dailyFlows(module) {
  const both = [
    ["list", "--json"],
    ["list"],
    ["status", "--json"],
    ["status"],
    ["current"],
    ["sessions", "--json"],
    ["sessions", "preview", SESSION],
    ["notifications", "--json"],
    ["activity", "--json"],
    ["mappings"],
    ["pool", "list", "--json"],
    ["dir", "--json"],
    ["picks", "--json"],
    ["limits", "--json"],
    ["auth-status", "--json"],
    ["switch", "list", "--json"],
    ["protection", "--json"],
  ];
  const nexus = [
    ["needs", "--json"],
    ["timeline", SESSION, "--json"],
    ["sessions", "search", "note", "--json"],
    ["mail", "status", "--json"],
    ["launches", "list", "--json"],
  ];
  return module === "agent-nexus" ? [...both, ...nexus] : both;
}

/** Run the daily flows of `modules` as `h`, in `cwd`; returns every output. */
export function runFlows(h, modules, cwd) {
  const outputs = [];
  for (const module of modules) for (const args of dailyFlows(module)) outputs.push(run(h, module, args, { cwd }));
  return outputs;
}

// ---------- search ----------

const SKIP_DIRS = new Set(["node_modules"]);
const MAX_FILE = 8 * 1024 * 1024;

/** Every regular file below `root` (symlinks not followed). */
export function filesBelow(root, { since = 0, exclude = [] } = {}) {
  const found = [];
  const skip = new Set(exclude.map((d) => path.resolve(d)));
  const walk = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (skip.has(path.resolve(full))) continue;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < 12) walk(full, depth + 1);
      } else if (e.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.size <= MAX_FILE && st.mtimeMs >= since) found.push(full);
        } catch {
          /* gone meanwhile */
        }
      }
    }
  };
  try {
    const st = fs.lstatSync(root);
    if (st.isFile()) return st.size <= MAX_FILE && st.mtimeMs >= since ? [root] : [];
  } catch {
    return [];
  }
  walk(root, 0);
  return found;
}

/** Where `needles` occur: in outputs, in files below `roots`, and in every Git
 *  object (decompressed) of `repos`. A SQLite store is searched as raw bytes, so
 *  text it keeps uncompressed counts. Returns `[where, needle]` pairs. */
export function findCanaries(needles, { outputs = [], roots = [], repos = [], env = process.env, since = 0, exclude = [] } = {}) {
  const hits = [];
  const scan = (where, text) => {
    for (const n of needles) if (text.includes(n)) hits.push([where, n]);
  };
  for (const o of outputs) scan(`output of ${o.args}`, o.out);
  for (const root of roots) {
    for (const file of filesBelow(root, { since, exclude })) {
      let buf;
      try {
        buf = fs.readFileSync(file);
      } catch {
        continue;
      }
      scan(file, buf.toString("latin1"));
      // A file written as UTF-16 (Windows tools) would hide ASCII from a byte search.
      if (buf.includes(0)) scan(`${file} (utf16)`, buf.toString("utf16le"));
    }
  }
  for (const repo of repos) {
    const r = spawnSync("git", ["cat-file", "--batch-all-objects", "--batch"], { cwd: repo, env, maxBuffer: 256 * 1024 * 1024 });
    assert.equal(r.status, 0, `git cat-file in ${repo}: ${r.stderr}`);
    scan(`git objects of ${repo}`, r.stdout.toString("latin1"));
    const tracked = spawnSync("git", ["ls-files", "-z"], { cwd: repo, env, encoding: "utf8" });
    for (const f of tracked.stdout.split("\0").filter(Boolean)) {
      try {
        scan(`tracked file ${path.join(repo, f)}`, fs.readFileSync(path.join(repo, f), "latin1"));
      } catch {
        /* deleted in the work tree */
      }
    }
  }
  return hits;
}

const machineTempRoots = () => [...new Set([os.tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp"])])];
const names = (root) => {
  try {
    return fs.readdirSync(root);
  } catch {
    return [];
  }
};

/** The entries of the machine's temp folders (this process's own and /tmp) now. */
export const machineTempSnapshot = () => new Map(machineTempRoots().map((root) => [root, new Set(names(root))]));

/** Entries of the machine's temp folders that appeared since `snapshot`, other
 *  than `exclude`: where a product that ignores TMPDIR would write. Best effort:
 *  a file added inside a temp folder that existed before is not seen (a walk of
 *  a developer machine's temp folder, 300 000 entries, takes minutes). */
export function newMachineTemp(snapshot, exclude = []) {
  const skip = new Set(exclude.map((d) => path.resolve(d)));
  const fresh = [];
  for (const [root, before] of snapshot) {
    for (const name of names(root)) {
      const full = path.resolve(root, name);
      if (!before.has(name) && !skip.has(full)) fresh.push(full);
    }
  }
  return fresh;
}

export const describeHits = (hits) => hits.map(([where, n]) => `  ${n} in ${where}`).join("\n");
