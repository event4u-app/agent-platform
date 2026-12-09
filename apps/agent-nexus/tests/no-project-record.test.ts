// road-to-projects-that-know-their-repositories AC1: with no project record every `--json` answer is what it
// is at the pin (aa5e95ffc). Pinned against the built CLI with a temp home holding one Claude session in a
// one-repository folder and no projects.json. The pin's field sets below were read from the pin's own build
// (differential run of 2026-12-09); the only addition this roadmap allows without a record is 4.1's
// one-entry `repositories` list on changes, diff and ship. Temp folders and a fake `claude` only.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const noShebang = process.platform === "win32" ? "the fake agent is a script with a shebang" : false;
const ID = "4a1b2c3d-0000-4000-8000-0000000004a1";
const KEY = `claude/work/${ID}`;

/** Field names a project record brings; none may appear anywhere in an answer while no record exists. */
const PROJECT_KEYS = new Set(["project", "projectId", "projectRevision", "projectName", "reach"]);

/** The pin's fields, in the pin's order. */
const PIN = {
  sessionRow: ["provider", "sessionId", "projectDir", "cwd", "summary", "mtimeMs", "birthtimeMs", "live", "file", "profile", "armed", "context", "cache", "git", "prs", "library", "kept", "vault", "canResume", "relation", "origin"],
  changes: ["key", "worktree", "source", "files", "more", "shelves", "stashes"],
  diff: ["key", "scope", "shared", "fingerprint", "base", "baseRef", "note", "files", "omitted", "more"],
  ship: ["owned", "reason", "shared", "others", "files", "left", "content", "message", "branch", "rename", "head", "remote", "ref", "pushUrl", "repo", "base", "prHead", "title", "setsUpstream", "ahead", "noPr", "stages", "next", "existing", "problem"],
  worktree: ["repository", "verdicts", "worktrees"],
};

const homes: string[] = [];
after(() => {
  for (const h of homes) fs.rmSync(h, { recursive: true, force: true });
});

interface World {
  home: string;
  repo: string;
  run: (...args: string[]) => { status: number | null; stdout: string; stderr: string };
  ran: () => Array<{ cwd: string; argv: string[]; reach: string | null }>;
}

/** A temp home: one Claude account whose agent is a fake that logs where it ran, one session in `work/app`
 *  (a repository with one changed and one new file), and no projects.json. */
function world(): World {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-noproj-")));
  homes.push(home);
  const dir = path.join(home, "work", "app");
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  g("config", "user.name", "t");
  g("config", "user.email", "t@example.com");
  g("config", "commit.gpgsign", "false");
  g("config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\n");
  g("add", ".");
  g("commit", "-qm", "base");
  fs.writeFileSync(path.join(dir, "a.txt"), "one\nTWO\n");
  fs.writeFileSync(path.join(dir, "new.md"), "x\n");
  const repo = fs.realpathSync.native(dir);
  const cfg = path.join(home, "claude", "work", "config");
  const proj = path.join(cfg, "projects", "-work-app");
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const ts = new Date(Date.now() - 60_000).toISOString();
  fs.writeFileSync(
    path.join(proj, `${ID}.jsonl`),
    [
      { type: "user", cwd: repo, sessionId: ID, timestamp: ts, uuid: "u1", message: { role: "user", content: "change things" } },
      { type: "assistant", cwd: repo, sessionId: ID, timestamp: ts, uuid: "a1", message: { role: "assistant", model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] } },
    ]
      .map((o) => JSON.stringify(o))
      .join("\n") + "\n",
  );
  const log = path.join(home, "ran.jsonl");
  const bin = path.join(home, "fake-claude.mjs");
  fs.writeFileSync(
    bin,
    `#!${process.execPath}\nimport * as fs from "node:fs";\nif (process.argv[2] === "plugin") process.exit(0);\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2), reach: process.env.AGENT_NEXUS_REACH ?? null }) + "\\n");\n`,
    { mode: 0o755 },
  );
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ active: {}, binaryPaths: { claude: bin } }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { cwd: repo, encoding: "utf8", timeout: 60_000, env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" } });
  const ran = () =>
    fs.existsSync(log)
      ? fs.readFileSync(log, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as { cwd: string; argv: string[]; reach: string | null })
      : [];
  return { home, repo, run, ran };
}

function json(r: { status: number | null; stdout: string; stderr: string }): unknown {
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`not JSON: ${r.stdout}\n${r.stderr}`);
  }
}

/** Every key path in `v` whose name a project record brings. */
function projectKeys(v: unknown, at = "$"): string[] {
  if (Array.isArray(v)) return v.flatMap((x, i) => projectKeys(x, `${at}[${i}]`));
  if (v && typeof v === "object") {
    return Object.entries(v as Record<string, unknown>).flatMap(([k, x]) => [...(PROJECT_KEYS.has(k) ? [`${at}.${k}`] : []), ...projectKeys(x, `${at}.${k}`)]);
  }
  return [];
}

/** No projects.json anywhere under the home: reading never creates the record. */
function noRecordWritten(home: string): void {
  const found: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 3) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === "work") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.startsWith("projects") && e.name.endsWith(".json")) found.push(p);
    }
  };
  walk(home, 0);
  assert.deepEqual(found, [], "a read wrote a project record");
}

const oneRepository = (repo: string) => [{ toplevel: repo, name: "app", start: true, branch: "main", changed: 2 }];

test("AC1 no project record: `project list` and `project resolve` answer empty and derived, and write nothing", gate, () => {
  const w = world();
  assert.deepEqual(json(w.run("project", "list", "--json")), { schema: 1, state: "absent", projects: [] });
  assert.deepEqual(json(w.run("project", "resolve", "--json")), { schema: 1, kind: "derived", root: w.repo });
  noRecordWritten(w.home);
});

test("AC1 no project record: `sessions --json` rows keep the pin's fields and carry no project or repositories", gate, () => {
  const w = world();
  const rows = json(w.run("sessions", "--json")) as Array<Record<string, unknown>>;
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.sessionId, ID);
  assert.equal(row.cwd, w.repo);
  const keys = Object.keys(row);
  for (const k of PIN.sessionRow) assert.ok(keys.includes(k), `the pin's field ${k} is missing`);
  assert.deepEqual(keys.filter((k) => PIN.sessionRow.includes(k)), PIN.sessionRow, "the pin's fields keep their order");
  assert.equal("repositories" in row, false, "one checkout: no repositories list (4.1)");
  assert.deepEqual(projectKeys(rows), []);
  noRecordWritten(w.home);
});

/** Fields other roadmaps added to these answers; each is allowed by name, per command, and nothing else is. */
const OTHER_ROADMAPS: Record<string, string[]> = {
  changes: [],
  diff: ["bases", "baseDefault"],
  ship: ["later", "floor", "effects"],
};

test("AC1 no project record: changes, diff and ship are the pin's answer plus 4.1's one-entry `repositories`", gate, () => {
  const w = world();
  const cases: Array<[string, string[], string[]]> = [
    ["changes", ["changes", KEY, "--json"], PIN.changes],
    ["diff", ["diff", KEY, "--json"], PIN.diff],
    ["ship", ["ship", KEY, "--json"], PIN.ship],
  ];
  for (const [name, args, pinKeys] of cases) {
    const o = json(w.run(...args)) as Record<string, unknown>;
    const keys = Object.keys(o);
    assert.deepEqual(keys.filter((k) => pinKeys.includes(k)), pinKeys, `${name}: the pin's fields, in order`);
    assert.deepEqual([...keys].sort(), [...pinKeys, ...OTHER_ROADMAPS[name], "repositories"].sort(), `${name}: exactly the pin's fields, the named fields of other roadmaps, and repositories`);
    assert.deepEqual(o.repositories, oneRepository(w.repo), `${name}: one entry, today's checkout`);
    assert.equal(keys.at(-1), "repositories", `${name}: the list is appended, nothing moves`);
    assert.deepEqual(projectKeys(o), [], name);
    if ("key" in o) assert.equal(o["key"], KEY, `${name}: answers for the session asked about`);
  }
  // The values mean something for the dirty fixture, not only the field names.
  const changes = json(w.run("changes", KEY, "--json")) as { worktree: string; files: Array<{ status: string; path: string }> };
  assert.equal(changes.worktree, w.repo);
  assert.deepEqual(changes.files.map((f) => `${f.status} ${f.path}`).sort(), ["? new.md", "M a.txt"]);
  const diff = json(w.run("diff", KEY, "--json")) as { files: Array<{ path: string }>; baseRef: string };
  assert.deepEqual(diff.files.map((f) => f.path).sort(), ["a.txt", "new.md"]);
  assert.equal(diff.baseRef, "main");
  const ship = json(w.run("ship", KEY, "--json")) as { branch: string; left: number };
  assert.equal(ship.branch, "main");
  assert.equal(ship.left, 2, "the two unstaged changes are what is left to ship");
  noRecordWritten(w.home);
});

test("AC1 no project record: `worktrees --json` is the pin's shape, one repository, no project grouping", gate, () => {
  const w = world();
  const groups = json(w.run("worktrees", "--json")) as Array<Record<string, unknown>>;
  assert.equal(groups.length, 1);
  assert.deepEqual(Object.keys(groups[0]), PIN.worktree);
  assert.equal(groups[0].repository, w.repo);
  assert.deepEqual(projectKeys(groups), []);
  noRecordWritten(w.home);
});

test("AC1 no project record: a plain `run` starts in the folder it was given, with no reach handed to the agent", { skip: gate.skip || noShebang }, () => {
  const w = world();
  // A new installation's worktree default (on) puts the first plain start in a tree of this repository, as at the pin.
  const t = w.run("run", "work");
  assert.equal(t.status, 0, t.stderr);
  const [one] = w.ran();
  assert.equal(path.dirname(one.cwd), path.join(w.repo, ".worktrees"));
  assert.match(t.stderr, /^Tree .+ on worktree-claude-[a-z0-9]+, from HEAD \(no remote\)\.\r?\n?$/);
  assert.equal(one.argv.length, 2);
  assert.equal(one.argv[0], "--session-id");
  assert.equal(one.reach, null, "AGENT_NEXUS_REACH is never seen by the agent");
  // In the folder itself: exactly the folder given.
  const r = w.run("run", "work", "--no-worktree");
  assert.equal(r.status, 0, r.stderr);
  const two = w.ran()[1];
  assert.equal(two.cwd, w.repo);
  assert.equal(two.argv[0], "--session-id");
  assert.equal(two.reach, null);
  noRecordWritten(w.home);
});
