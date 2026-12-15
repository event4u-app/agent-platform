import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { frontDoor, runFrontDoor, SHORT_HELP, type FrontDeps } from "../src/front-door.js";

// road-to-one-session-behind-every-door 1.1–1.4: `anx`, the short front door (OQ-S1,
// arena 2026-12-15). Every short form is translated into a long form that already
// exists, so alias and long form run the same function by construction; the built
// cases below run both and compare.

const HOSTED = "persistent" as const;
const HERE = "ephemeral" as const;

test("a bare anx starts a hosted session in this folder and joins it", () => {
  assert.deepEqual(frontDoor([], HOSTED), { kind: "start", bg: false, start: ["host", "start", "--json"] });
});

test("the prompt words become the first prompt, the front door's flags go to host start", () => {
  assert.deepEqual(frontDoor(["fix", "the", "build", "--provider", "codex", "--model", "o9", "--effort", "high"], HOSTED), {
    kind: "start",
    bg: false,
    start: ["host", "start", "--provider", "codex", "--model", "o9", "--effort", "high", "--prompt", "fix the build", "--json"],
  });
});

test("--bg starts it and does not join", () => {
  assert.deepEqual(frontDoor(["--bg", "write tests"], HOSTED), { kind: "start", bg: true, start: ["host", "start", "--prompt", "write tests", "--json"] });
});

test("after -- every word is prompt, a front-door word or flag included", () => {
  const p = frontDoor(["--", "ls", "--bg", "-c"], HOSTED);
  assert.deepEqual(p, { kind: "start", bg: false, start: ["host", "start", "--prompt", "ls --bg -c", "--json"] });
});

test("without tmux it runs like run, in this window, and says it ends with the window", () => {
  const p = frontDoor(["hello", "--provider", "codex"], HERE);
  assert.equal(p.kind, "here");
  if (p.kind !== "here") return;
  assert.deepEqual(p.argv, ["run", "--provider", "codex", "--", "hello"]);
  assert.match(p.note, /ends when (the|this) window closes/);
  assert.deepEqual(frontDoor([], HERE), { kind: "here", argv: ["run"], note: p.note });
});

test("--bg without tmux is refused: nothing could keep the session running", () => {
  const p = frontDoor(["--bg"], HERE);
  assert.equal(p.kind, "refuse");
});

test("-c, -r and -p are run's own flags, passed on whole", () => {
  for (const argv of [["-c"], ["-r"], ["-r", "abc"], ["-p", "hi", "--output-format", "json"], ["--continue"], ["--resume", "x"], ["--print", "-"], ["-c", "--model", "m"]]) {
    assert.deepEqual(frontDoor(argv, HOSTED), { kind: "long", argv: ["run", ...argv] }, argv.join(" "));
    assert.deepEqual(frontDoor(argv, HERE), { kind: "long", argv: ["run", ...argv] }, argv.join(" "));
  }
});

test("--bg with -c, -r or -p is refused", () => {
  for (const argv of [["-c", "--bg"], ["--bg", "-p", "x"], ["-r", "--bg"]]) assert.equal(frontDoor(argv, HOSTED).kind, "refuse", argv.join(" "));
});

test("each short verb is its long form", () => {
  const cases: [string[], string[]][] = [
    [["ls"], ["host", "list"]],
    [["ls", "--json"], ["host", "list", "--json"]],
    [["attach", "abc"], ["host", "attach", "abc"]],
    [["attach", "abc", "--new-window"], ["host", "attach", "abc", "--new-window"]],
    [["logs", "abc", "--limit", "5"], ["timeline", "abc", "--limit", "5"]],
    [["end", "abc", "--yes"], ["host", "end", "abc", "--yes"]],
    [["stop", "abc"], ["host", "interrupt", "abc"]],
    [["stop", "abc", "--json"], ["host", "interrupt", "abc", "--json"]],
    [["app"], ["gui"]],
    [["chat", "abc"], ["chat", "abc"]],
    [["chat", "--new"], ["chat", "--new"]],
    [["--version"], ["--version"]],
    [["-v"], ["--version"]],
  ];
  for (const [short, long] of cases) {
    assert.deepEqual(frontDoor(short, HOSTED), { kind: "long", argv: long }, short.join(" "));
    assert.deepEqual(frontDoor(short, HERE), { kind: "long", argv: long }, short.join(" "));
  }
});

test("help is the short help, in every spelling", () => {
  for (const argv of [["help"], ["--help"], ["-h"]]) assert.deepEqual(frontDoor(argv, HOSTED), { kind: "help" });
});

test("app takes nothing after it", () => {
  assert.equal(frontDoor(["app", "x"], HOSTED).kind, "refuse");
});

test("stop is host interrupt, never a prompt, also without tmux", () => {
  assert.deepEqual(frontDoor(["stop", "abc"], HERE), { kind: "long", argv: ["host", "interrupt", "abc"] });
  assert.deepEqual(frontDoor(["stop"], HOSTED), { kind: "long", argv: ["host", "interrupt"] });
});

test("an unknown option is refused naming the long form, never passed to the tool", () => {
  const p = frontDoor(["--dangerously-skip-permissions"], HOSTED);
  assert.equal(p.kind, "refuse");
  if (p.kind === "refuse") assert.match(p.message, /agent-nexus run/);
  for (const flag of ["--provider", "--model", "--effort"]) assert.equal(frontDoor([flag], HOSTED).kind, "refuse", `${flag} without a value`);
});

test("the short help shows only the front door", () => {
  for (const word of ["anx [prompt]", "--bg", "-c", "-r", "-p", "anx ls", "anx attach", "anx logs", "anx stop", "anx end", "anx app", "anx chat", "agent-nexus help"]) {
    assert.ok(SHORT_HELP.includes(word), `short help lacks ${word}`);
  }
  // The long command list stays in agent-nexus help: no account, MCP or settings verbs here.
  for (const word of ["accounts", "mcp ", "privacy", "uninstall"]) assert.ok(!SHORT_HELP.includes(word), `short help shows ${word}`);
  assert.ok(SHORT_HELP.split("\n").length <= 30, "short help stays short");
});

function deps(over: Partial<FrontDeps> = {}): FrontDeps & { calls: string[][]; out: string[]; err: string[]; code: number | undefined } {
  const d = {
    calls: [] as string[][],
    out: [] as string[],
    err: [] as string[],
    code: undefined as number | undefined,
    startHosted: (argv: string[]) => {
      d.calls.push(["start", ...argv]);
      return { status: 0, stdout: `${JSON.stringify({ key: "claude/work/ab12", cwd: "/w" })}\n` };
    },
    runLong: async (argv: string[]) => {
      d.calls.push(["long", ...argv]);
    },
    print: (line: string) => void d.out.push(line),
    warn: (line: string) => void d.err.push(line),
    exit: (code: number) => {
      d.code = code;
    },
    ...over,
  };
  return d;
}

test("start joins the session host start made, by the key it answered", async () => {
  const d = deps();
  await runFrontDoor({ kind: "start", bg: false, start: ["host", "start", "--json"] }, d);
  assert.deepEqual(d.calls, [["start", "host", "start", "--json"], ["long", "host", "attach", "claude/work/ab12"]]);
});

test("--bg prints the key and the ways to join and end it, and joins nothing", async () => {
  const d = deps();
  await runFrontDoor({ kind: "start", bg: true, start: ["host", "start", "--json"] }, d);
  assert.deepEqual(d.calls, [["start", "host", "start", "--json"]]);
  assert.match(d.out.join("\n"), /claude\/work\/ab12/);
  assert.match(d.out.join("\n"), /anx attach claude\/work\/ab12/);
  assert.match(d.out.join("\n"), /anx end claude\/work\/ab12/);
});

test("a failed host start exits with its code and joins nothing", async () => {
  const d = deps({ startHosted: () => ({ status: 86, stdout: "" }) });
  await runFrontDoor({ kind: "start", bg: false, start: ["host", "start", "--json"] }, d);
  assert.equal(d.code, 86);
  assert.ok(!d.calls.some((c) => c[0] === "long"));
});

test("an answer without a key is a failure, never a join of nothing", async () => {
  const d = deps({ startHosted: () => ({ status: 0, stdout: "not json\n" }) });
  await runFrontDoor({ kind: "start", bg: false, start: ["host", "start", "--json"] }, d);
  assert.equal(d.code, 1);
  assert.ok(!d.calls.some((c) => c[0] === "long"));
});

test("here says first that the session ends with the window, then runs", async () => {
  const d = deps();
  await runFrontDoor({ kind: "here", argv: ["run"], note: "note" }, d);
  assert.deepEqual(d.err, ["note"]);
  assert.deepEqual(d.calls, [["long", "run"]]);
});

test("refuse writes the reason and exits 1; help prints the short help", async () => {
  const d = deps();
  await runFrontDoor({ kind: "refuse", message: "no" }, d);
  assert.deepEqual([d.err, d.code], [["anx: no"], 1]);
  const h = deps();
  await runFrontDoor({ kind: "help" }, h);
  assert.deepEqual(h.out, [SHORT_HELP]);
});

// Over the BUILT bins: the short form and its long form give the same answer.
const DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist");
const ANX = path.join(DIST, "anx.js");
const LONG = path.join(DIST, "index.js");
const built = { skip: fs.existsSync(ANX) ? false : "run `npm run build` first (dist/anx.js missing)" };

function both(short: string[], long: string[]): { a: ReturnType<typeof spawnSync>; l: ReturnType<typeof spawnSync> } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "anx-door-"));
  try {
    // Its own tmux socket and socket folder: `host list` never reads the person's host server.
    const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOST_SOCKET: `anx-door-${process.pid}`, TMUX_TMPDIR: home };
    const a = spawnSync(process.execPath, [ANX, ...short], { env, encoding: "utf8", input: "" });
    const l = spawnSync(process.execPath, [LONG, ...long], { env, encoding: "utf8", input: "" });
    return { a, l };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test("built: anx ls --json answers as agent-nexus host list --json", built, () => {
  const { a, l } = both(["ls", "--json"], ["host", "list", "--json"]);
  assert.equal(a.status, l.status, String(a.stderr));
  assert.equal(a.stdout, l.stdout);
});

test("built: anx --version is agent-nexus --version", built, () => {
  const { a, l } = both(["--version"], ["--version"]);
  assert.equal(a.status, 0, String(a.stderr));
  assert.equal(a.stdout, l.stdout);
});

test("built: anx --help is the short help and exits 0", built, () => {
  const { a } = both(["--help"], ["help"]);
  assert.equal(a.status, 0, String(a.stderr));
  assert.equal(String(a.stdout).replace(/\r\n/g, "\n"), `${SHORT_HELP}\n`);
});

test("built: anx stop answers as agent-nexus host interrupt, and starts nothing", built, () => {
  const { a, l } = both(["stop", "claude/work/none", "--json"], ["host", "interrupt", "claude/work/none", "--json"]);
  assert.equal(a.status, l.status, String(a.stderr));
  assert.notEqual(a.status, 0);
  assert.equal(a.stdout, l.stdout);
  assert.equal(String(a.stderr), String(l.stderr));
});
