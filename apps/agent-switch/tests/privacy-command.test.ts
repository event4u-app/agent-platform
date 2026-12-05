import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { REARM_MODULES } from "../src/commands/privacy.js";
import { loadManifest, type Manifest, privacyReport, type PrivacyReport, renderPrivacyStatus } from "../src/privacy-status.js";

// Privacy roadmap 4.1: `privacy status` names every store with its class,
// owner and guard, and every written store without a named guard; 2.7: `privacy
// rearm` replays what the quarantine holds once the guard works.

const PRODUCT = "agent-switch";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const CORPUS = path.resolve(HERE, "../../../../tests/fixtures/secrets/found");
const AWS = /AKIA\w+/.exec(fs.readFileSync(path.join(CORPUS, "aws-access-key.txt"), "utf8").split("{{cut}}").join(""))![0];

/** The product folder (holds src/index.ts), walking up from dist-test/tests/. */
function productRoot(): string {
  let dir = HERE;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "src", "index.ts"))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error("product root (src/index.ts) not found");
}

const FIXTURE: Manifest = {
  product: PRODUCT,
  stores: [
    { name: "activity", path: ".agent-switch/activity.jsonl", root: "home", privacy: "personal", owner: "machine", status: "active", writer: ["src/activity.ts"], guard: "secret-guard" },
    { name: "state", path: ".agent-switch/state.json", root: "home", privacy: "personal", owner: "machine", status: "active", writer: ["src/profiles.ts"], guard: { reason: "settings the product sets" } },
    { name: "codex-auth", path: ".agent-switch/<provider>/<name>/config/auth.json", root: "home", privacy: "secret", owner: "user", status: "active", writer: ["src/x.ts"], guard: { reason: "a credential by design" } },
    { name: "peer-sessions", path: ".agent-switch/host/sessions.json", root: "home", privacy: "personal", owner: "machine", status: "active", read_only: true, writer: [], readers: ["src/y.ts"] } as Manifest["stores"][number],
    { name: "readme", path: "README.md", privacy: "public", owner: "project", status: "active", writer: ["src/z.ts"], guard: "secret-guard" },
  ],
};

test("a planted written store without a named guard is named under unguarded", () => {
  const planted: Manifest = {
    ...FIXTURE,
    stores: [
      ...FIXTURE.stores,
      { name: "planted-notes", path: ".agent-switch/notes.jsonl", root: "home", privacy: "personal", owner: "user", status: "active", writer: ["src/notes.ts"] },
      { name: "planted-retired", path: ".agent-switch/old.jsonl", root: "home", privacy: "personal", owner: "user", status: "retired", writer: ["src/old.ts"] },
    ],
  };
  const r = privacyReport(planted, {}, { stores: {}, total: 0 }, PRODUCT);
  const names = r.unguarded.map((u) => u.name);
  assert.ok(names.includes("planted-notes"), "the planted store is named");
  assert.equal(r.unguarded.find((u) => u.name === "planted-notes")!.reason, "no guard declared");
  assert.equal(r.stores.find((s) => s.name === "planted-notes")!.guard, "none: no guard declared");
  assert.deepEqual(names.sort(), ["codex-auth", "planted-notes", "state"], "guarded, read-only and retired rows are not unguarded writes");
  assert.match(renderPrivacyStatus(r, PRODUCT), /^ {2}planted-notes \[personal\]: no guard declared$/m);
});

test("guard column: a named guard, or none with the reason", () => {
  const r = privacyReport(FIXTURE, {}, { stores: {}, total: 0 }, PRODUCT);
  const g = Object.fromEntries(r.stores.map((s) => [s.name, s.guard]));
  assert.deepEqual(g, {
    activity: "secret-guard",
    state: "none: settings the product sets",
    "codex-auth": "none: a credential by design",
    "peer-sessions": "none: read only",
    readme: "secret-guard",
  });
  assert.deepEqual(r.totals, { stores: 5, written: 4, guarded: 2, unguarded: 2, by_privacy: { secret: 1, personal: 3, public: 1 } });
});

test("a row's session_text reaches its store line; a row without it is false", () => {
  const withText: Manifest = { ...FIXTURE, stores: FIXTURE.stores.map((s) => (s.name === "activity" ? { ...s, session_text: true } : s)) };
  const r = privacyReport(withText, {}, { stores: {}, total: 0 }, PRODUCT);
  assert.deepEqual(r.stores.filter((s) => s.session_text).map((s) => s.name), ["activity"]);
  assert.ok(r.stores.every((s) => typeof s.session_text === "boolean"));
});

test("human output of a small manifest, with hits and a held quarantine (snapshot)", () => {
  const hits = { activity: { count: 3, categories: { "aws-access-key": 2, "github-pat": 1 }, last: "2026-12-05T10:00:00.000Z" }, "hook-events": { count: 1, categories: { jwt: 1 }, last: "" } };
  const r = privacyReport(FIXTURE, hits, { stores: { activity: 2 }, total: 2 }, PRODUCT);
  assert.equal(
    renderPrivacyStatus(r, PRODUCT),
    `agent-switch privacy status · 5 stores in store-manifest.json
  written 4 · guarded by a named guard 2 · unguarded 2 (named below)
  classes: secret 1 · personal 3 · public 1

Stores (class, owner, where, guard, status; no content, paths in --json are relative)
  secret (1)
    STORE       OWNER  ROOT  GUARD             STATUS
    codex-auth  user   home  none (unguarded)  active
  personal (3)
    STORE          OWNER    ROOT  GUARD             STATUS
    activity       machine  home  secret-guard      active
    peer-sessions  machine  home  read only         active
    state          machine  home  none (unguarded)  active
  public (1)
    STORE   OWNER    ROOT  GUARD         STATUS
    readme  project  repo  secret-guard  active

Unguarded written stores (2): written without a named guard, and why
  codex-auth [secret]: a credential by design
  state [personal]: settings the product sets

Guard hits on this machine (counts only, never a value)
  activity: 3 (aws-access-key 2, github-pat 1) · last 2026-12-05T10:00:00.000Z
  hook-events: 1 (jwt 1) · not a manifest row

Quarantine: 2 held entries (activity 2); the credential check was not working when they were written.
  Run \`agent-switch privacy rearm\` to check them once it works again.
`,
  );
});

function run(home: string, args: string[]): { stdout: string; stderr: string; status: number | null } {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    env: { ...process.env, AGENT_SWITCH_HOME: path.join(home, ".agent-switch"), HOME: home, USERPROFILE: home, NO_COLOR: "1" },
    encoding: "utf8",
  });
  return { stdout: res.stdout, stderr: res.stderr, status: res.status };
}

test("`privacy status --json` lists every row of the shipped manifest, without a resolved path", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-privacy-"));
  try {
    const shipped = JSON.parse(fs.readFileSync(path.join(productRoot(), "store-manifest.json"), "utf8")) as Manifest;
    assert.deepEqual(loadManifest(PRODUCT).stores.length, shipped.stores.length, "the module finds the product's own manifest");
    const res = run(home, ["privacy", "status", "--json"]);
    assert.equal(res.status, 0, res.stderr);
    const r = JSON.parse(res.stdout) as PrivacyReport;
    assert.equal(r.product, PRODUCT);
    assert.deepEqual(r.stores.map((s) => s.name).sort(), shipped.stores.map((s) => s.name).sort());
    assert.equal(r.unguarded.length, r.totals.unguarded);
    for (const s of r.stores) assert.match(s.guard, /^(secret-guard|none: .+)$/, s.name);
    for (const leak of [home, fs.realpathSync(home), os.homedir()]) assert.ok(!res.stdout.includes(leak), `output carries ${leak}`);
    const human = run(home, ["privacy", "status"]);
    assert.equal(human.status, 0, human.stderr);
    for (const u of r.unguarded) assert.ok(human.stdout.includes(`  ${u.name} [`), `${u.name} is named in the human output`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`privacy rearm` replays a held activity entry and refuses a held credential", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-privacy-"));
  try {
    const root = path.join(home, ".agent-switch");
    const q = path.join(root, "guard", "quarantine", PRODUCT);
    fs.mkdirSync(q, { recursive: true });
    const clean = { at: "2026-12-05T09:00:00.000Z", kind: "login", target: "claude/work", action: "held-then-replayed", reason: "quarantine test", ok: true };
    const dirty = { ...clean, action: "held-with-token", reason: `server said ${AWS}` };
    fs.writeFileSync(
      path.join(q, "activity.jsonl"),
      [clean, dirty].map((e) => JSON.stringify({ at: e.at, store: "activity", text: JSON.stringify(e) })).join("\n") + "\n",
    );
    const status = run(home, ["privacy", "status"]);
    assert.match(status.stdout, /Quarantine: 2 held entries \(activity 2\)/);
    assert.match(status.stdout, /agent-switch privacy rearm/);

    const res = run(home, ["privacy", "rearm", "--json"]);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout), { ok: true, working: true, replayed: 1, refused: 1, superseded: 0, kept: 0, held: 0 });
    const log = fs.readFileSync(path.join(root, "activity.jsonl"), "utf8");
    assert.ok(log.includes("held-then-replayed"), "the clean entry reached the activity log");
    assert.ok(!log.includes(AWS) && !log.includes("held-with-token"), "the held credential did not");
    assert.ok(!fs.existsSync(path.join(q, "activity.jsonl")), "the quarantine file is gone");
    assert.match(run(home, ["privacy", "rearm"]).stdout, /^The credential check works\. Quarantine: replayed 0, refused 0, superseded 0, kept 0\.$/m);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("rearm loads every module that registers an onRearm replay", () => {
  const src = path.join(productRoot(), "src");
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []));
  const registering = walk(src)
    .filter((f) => path.basename(f) !== "store-guard.ts" && /\bonRearm\(\s*["']/.test(fs.readFileSync(f, "utf8")))
    .map((f) => path.relative(path.join(src, "commands"), f).split(path.sep).join("/").replace(/\.ts$/, ".js"))
    .map((r) => (r.startsWith(".") ? r : `./${r}`))
    .sort();
  assert.ok(registering.length > 0);
  assert.deepEqual([...REARM_MODULES].sort(), registering);
});
