import { test } from "node:test";
import assert from "node:assert/strict";

import { parseArgs, parseExec, parseRun, resolveProviderValue } from "../src/args.js";

// Round-2 review F1: a value-flag's VALUE must never leak into the positionals.
// `remove --provider codex opfer` must target `opfer`, not `codex`.

test("parseArgs consumes --provider's value (flag-first) — value does NOT leak into positionals", () => {
  const p = parseArgs(["remove", "--provider", "codex", "opfer"]);
  assert.equal(p.cmd, "remove");
  assert.equal(p.providerId, "codex");
  assert.equal(p.providerExplicit, true);
  assert.deepEqual(p.positional, ["opfer"]); // NOT ["codex", "opfer"]
});

test("parseArgs gives `host start --cwd DIR` its folder, not a stray positional", () => {
  const p = parseArgs(["host", "start", "work", "--cwd", "/tmp/repo"]);
  assert.deepEqual(p.positional, ["start", "work"]);
  assert.equal(p.flags.cwd, "/tmp/repo");
});

test("parseArgs gives `pr create` its base and the confirmed plan's values, not stray positionals", () => {
  const p = parseArgs(["pr", "create", "claude/w/s", "--base", "dev/v3", "--title", "T", "--expect-branch", "feat", "--expect-head", "abc", "--expect-remote", "origin", "--expect-ref", "refs/heads/feat", "--yes"]);
  assert.deepEqual(p.positional, ["create", "claude/w/s"]);
  assert.deepEqual(
    { base: p.flags.base, b: p.flags["expect-branch"], h: p.flags["expect-head"], r: p.flags["expect-remote"], ref: p.flags["expect-ref"], yes: p.flags.yes },
    { base: "dev/v3", b: "feat", h: "abc", r: "origin", ref: "refs/heads/feat", yes: true },
  );
});

test("parseArgs gives `timeline <session> --subagent ID` its id, not a stray positional (arena r2 04 F1)", () => {
  const p = parseArgs(["timeline", "claude/work/s1", "--subagent", "a39139b91dc5ad63f", "--json"]);
  assert.deepEqual(p.positional, ["claude/work/s1"]);
  assert.equal(p.flags.subagent, "a39139b91dc5ad63f");
  assert.equal(p.flags.json, true);
});

test("parseArgs handles the flag AFTER the positional too", () => {
  const p = parseArgs(["remove", "opfer", "--provider", "codex"]);
  assert.equal(p.providerId, "codex");
  assert.deepEqual(p.positional, ["opfer"]);
});

test("parseArgs collects boolean flags and defaults provider to claude", () => {
  const p = parseArgs(["list", "--json"]);
  assert.equal(p.cmd, "list");
  assert.equal(p.providerId, "claude");
  assert.equal(p.providerExplicit, false);
  assert.equal(p.flags.json, true);
  assert.deepEqual(p.positional, []);

  const r = parseArgs(["remove", "opfer", "--force"]);
  assert.equal(r.flags.force, true);
  assert.deepEqual(r.positional, ["opfer"]);
});

test("parseArgs consumes --shell / --source values", () => {
  assert.equal(parseArgs(["shellenv", "--shell", "fish"]).flags.shell, "fish");
  assert.deepEqual(parseArgs(["shellenv", "--shell", "fish"]).positional, []);
  const s = parseArgs(["share", "on", "--source", "work"]);
  assert.deepEqual(s.positional, ["on"]); // "work" is the --source value, not a positional
  assert.equal(s.flags.source, "work");
});

test("parseArgs consumes notify's --kind/--title/--message values (regression: GUI notify + fetch-fail alerts)", () => {
  // These flags carry the notification content. If any is treated as a boolean
  // switch, its value leaks into positionals and `notify` dies with
  // "needs at least --title or --message" — the bug behind the dead test button
  // and the missing usage-fetch-failure notifications.
  const p = parseArgs(["notify", "--kind", "success", "--title", "Auto-switched account", "--message", "a → b (dev test)."]);
  assert.equal(p.flags.kind, "success");
  assert.equal(p.flags.title, "Auto-switched account");
  assert.equal(p.flags.message, "a → b (dev test).");
  assert.deepEqual(p.positional, []); // none of the values leaked in
});

test("parseArgs consumes providers' --surface value", () => {
  const p = parseArgs(["providers", "enable", "--provider", "claude", "--surface", "cli"]);
  assert.equal(p.flags.surface, "cli");
  assert.equal(p.providerId, "claude");
  assert.deepEqual(p.positional, ["enable"]); // "cli" is the --surface value, not a positional
});

test("parseArgs consumes providers link's --path value", () => {
  const p = parseArgs(["providers", "link", "--provider", "codex", "--path", "/opt/bin/codex"]);
  assert.equal(p.flags.path, "/opt/bin/codex");
  assert.equal(p.providerId, "codex");
  assert.deepEqual(p.positional, ["link"]); // the path is the --path value, not a positional
});

test("parseArgs throws on an explicit invalid provider (testable, not process.exit)", () => {
  assert.throws(() => parseArgs(["use", "--provider", "bogus", "x"]), /unknown provider/);
});

test("resolveProviderValue: undefined → claude, valid → itself, invalid → throws", () => {
  assert.equal(resolveProviderValue(undefined), "claude");
  assert.equal(resolveProviderValue("antigravity"), "antigravity");
  assert.throws(() => resolveProviderValue("nope"), /unknown provider/);
});

test("parseRun strips --provider but passes the rest through verbatim", () => {
  assert.deepEqual(parseRun(["--provider", "codex", "work", "exec", "hi"]), {
    providerId: "codex",
    name: "work",
    args: ["exec", "hi"],
  });
  // passthrough flags (for the underlying binary) survive
  assert.deepEqual(parseRun(["work", "--", "--resume"]), {
    providerId: "claude",
    name: "work",
    args: ["--resume"],
  });
});

test("parseRun drops only the first bare `--`: the binary would read everything after it as prompt text", () => {
  assert.deepEqual(parseRun(["work", "--", "--bg", "do it"]).args, ["--bg", "do it"]);
  assert.deepEqual(parseRun(["work", "--", "--", "--literal"]).args, ["--", "--literal"]);
  assert.deepEqual(parseRun(["work", "-p", "hi"]).args, ["-p", "hi"]);
});

test("parseRun takes --tmux and --force as its own only before `--`", () => {
  const own = parseRun(["work", "--force", "--tmux", "--", "--resume"]);
  assert.deepEqual(own.args, ["--resume"]);
  assert.equal(own.force, true);
  assert.equal(own.tmux, true);
  const theirs = parseRun(["work", "--", "--force"]);
  assert.deepEqual(theirs.args, ["--force"]);
  assert.equal(theirs.force, undefined);
});

test("parseRun takes --cwd as an agent-nexus flag, never a passthrough one", () => {
  assert.deepEqual(parseRun(["work", "--cwd", "/tmp/repo", "--resume"]), {
    providerId: "claude",
    name: "work",
    args: ["--resume"],
    cwd: "/tmp/repo",
  });
  assert.throws(() => parseRun(["work", "--cwd"]), /--cwd needs a folder/);
});

test("parseRun leaves --cwd and --provider after `--` to the provider binary", () => {
  assert.deepEqual(parseRun(["work", "--", "--cwd", "/x", "--provider", "y"]), {
    providerId: "claude",
    name: "work",
    args: ["--cwd", "/x", "--provider", "y"],
  });
  assert.deepEqual(parseRun(["work", "--cwd", "/r", "--", "--cwd", "/x"]), {
    providerId: "claude",
    name: "work",
    args: ["--cwd", "/x"],
    cwd: "/r",
  });
});

test("`rebind side --when-idle --session s-1` keeps the session id out of the positionals", () => {
  const p = parseArgs(["rebind", "side", "--when-idle", "--session", "s-1", "--profile", "work"]);
  assert.deepEqual(p.positional, ["side"]);
  assert.equal(p.flags["when-idle"], true);
  assert.equal(p.flags.session, "s-1");
  assert.equal(p.flags.profile, "work");
});

test("parseExec: own flags only before `--`; everything after reaches the binary untouched", () => {
  assert.deepEqual(parseExec(["--provider", "codex", "--", "exec", "--json", "-"]), {
    providerId: "codex",
    exclude: [],
    plain: false,
    args: ["exec", "--json", "-"],
  });
  assert.deepEqual(parseExec(["--provider", "codex", "--exclude", "Matze1,Matze2", "--plain", "--", "exec", "--provider", "x"]), {
    providerId: "codex",
    exclude: ["Matze1", "Matze2"],
    plain: true,
    args: ["exec", "--provider", "x"],
  });
  assert.deepEqual(parseExec(["exec", "-"]), { providerId: "claude", exclude: [], plain: false, args: ["exec", "-"] }, "no separator: all of it is the binary's");
  assert.throws(() => parseExec(["--exclude"]), /--exclude needs/);
});

test("parseArgs gives `diff <session> --since FP` its fingerprint (arena r3: the review poll lost it)", () => {
  const p = parseArgs(["diff", "claude/w/s", "--scope", "uncommitted", "--json", "--since", "abc123"]);
  assert.deepEqual(p.positional, ["claude/w/s"]);
  assert.equal(p.flags.since, "abc123");
});

test("parseArgs gives `sign-in-browser --dir DIR URL` its folder and leaves the URL positional", () => {
  const p = parseArgs(["sign-in-browser", "--dir", "/tmp/profile", "https://claude.ai/login"]);
  assert.deepEqual(p.positional, ["https://claude.ai/login"]);
  assert.equal(p.flags.dir, "/tmp/profile");
});

test("every flag a command reads as a string is a value flag (the class behind --base, --subagent, --since)", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const root = path.resolve(import.meta.dirname, "..", "..", "src");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (f.endsWith(".ts")) files.push(f);
    }
  };
  walk(root);
  const argsSrc = fs.readFileSync(path.join(root, "args.ts"), "utf8");
  const listed = new Set([...argsSrc.split("const VALUE_FLAGS = new Set([")[1].split("]);")[0].matchAll(/"([a-z][a-z-]*)"/g)].map((m) => m[1]));
  // A command's own value flags (COMMAND_VALUE_FLAGS) are consumed by the parser too.
  for (const m of argsSrc.split("const COMMAND_VALUE_FLAGS")[1].split("\n};")[0].matchAll(/new Set\(\[([^\]]*)\]\)/g)) {
    for (const f of m[1].matchAll(/"([a-z][a-z-]*)"/g)) listed.add(f[1]);
  }
  const missing: string[] = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/typeof flags(?:\.([a-zA-Z_]\w*)|\["([a-z-]+)"\]) === "string"/g)) {
      const name = m[1] ?? m[2];
      if (!listed.has(name)) missing.push(`${name} (${path.relative(root, f)})`);
    }
  }
  assert.deepEqual(missing, []);
});

test("parseRun reads `-c` and `-r [ref]` in front of the account name as its own (road-to-one-session-behind-every-door 2.2, 2.3)", () => {
  assert.deepEqual(parseRun(["-c"]), { providerId: "claude", args: [], pick: { mode: "continue" } });
  assert.deepEqual(parseRun(["--cwd", "/tmp/repo", "-r", "beef"]), { providerId: "claude", args: [], cwd: "/tmp/repo", pick: { mode: "resume", ref: "beef" } });
  assert.deepEqual(parseRun(["-r", "--", "--verbose"]), { providerId: "claude", args: ["--verbose"], pick: { mode: "resume" } });
  // After a name, `-c` stays the tool's own flag, as before.
  assert.deepEqual(parseRun(["work", "-c"]), { providerId: "claude", name: "work", args: ["-c"] });
  assert.throws(() => parseRun(["-c", "work"]), /-c takes the account of the session/);
  assert.throws(() => parseRun(["-c", "--worktree"]), /-c and -r continue where the session ran/);
});

test("parseRun: `-c` with --provider is refused, the session decides the provider", () => {
  assert.throws(() => parseRun(["--provider", "codex", "-c"]), /--provider does not apply/);
});

test("parseArgs: for a start, its own flags end at `--`; the rest is the wrapped command line", () => {
  for (const cmd of ["dir", "exec", "run", "resume", "launch"]) {
    const p = parseArgs([cmd, "--provider", "codex", "--guard", "--", "exec", "--json", "--provider", "nope", "x"]);
    assert.equal(p.providerId, "codex", cmd);
    assert.equal(p.flags.json, undefined, `${cmd}: a --json after -- is the tool's`);
    assert.equal(p.flags.guard, true);
    assert.deepEqual(p.positional, [], cmd);
    assert.deepEqual(p.wrapped, ["exec", "--json", "--provider", "nope", "x"], cmd);
  }
  assert.equal(parseArgs(["dir", "--guard"]).wrapped, null, "no -- , nothing wrapped");
  // Other commands read the whole line as before.
  const other = parseArgs(["agents", "--json", "--", "--plain"]);
  assert.equal(other.flags.plain, true);
  assert.equal(other.wrapped, null);
});

test("swarm start --target URL --roles a,b --confirm-host H and swarm explorers set --max-per-host N take values (crowd 4.1-4.4)", () => {
  const a = parseArgs(["swarm", "start", "--target", "http://localhost:3000/", "--roles", "a,b", "--confirm-host", "shop.example.com:443", "--prompt", "go"]);
  assert.equal(a.flags.target, "http://localhost:3000/");
  assert.equal(a.flags.roles, "a,b");
  assert.equal(a.flags["confirm-host"], "shop.example.com:443");
  assert.deepEqual(a.positional, ["start"]);
  const b = parseArgs(["swarm", "explorers", "set", "--max-per-host", "3"]);
  assert.equal(b.flags["max-per-host"], "3");
  assert.deepEqual(b.positional, ["explorers", "set"]);
});

test("worktrees delete-branch <main> <branch> --tip <sha> takes the sha as a value, never a positional", () => {
  const sha = "a".repeat(40);
  const p = parseArgs(["worktrees", "delete-branch", "/code/app", "worktree-x", "--tip", sha, "--yes", "--json"]);
  assert.equal(p.flags.tip, sha);
  assert.deepEqual(p.positional, ["delete-branch", "/code/app", "worktree-x"]);
});
