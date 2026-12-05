// Phase 3.3 of road-to-privacy-that-holds-in-every-product: profiles stay apart
// in Switch and Nexus. Two Claude profiles of one person on one machine, p1 and
// p2, hold a transcript with the same session id and the same working directory,
// each with its own canaries: a credential (token-shaped, built at run time), a
// prompt history line and the session's text. With one profile active, the
// commands that act for that profile (status, preview, handoff, timeline, run,
// exec) must neither show the other profile's canaries nor open the other
// profile's credential, history or transcripts; every file a product process
// opens is logged by privacy-guard.mjs, so the second half is checked on the
// files themselves, not only on what is printed.
//
// Read by design and not counted: the other profile's login identity
// (.claude.json, account.json), its shared-login marker, and its usage readout
// (usage-latest.json, usage-history.json), which `dir`/`exec` weigh for the
// balanced pick ("rule > balanced pick > active"). Listing commands (`list`,
// `sessions`, `auth-status`) cover every profile on purpose and are not checked.
//
// A switch during a run: a stand-in `claude` started by `run p1` switches the
// active profile to p2 while it runs and then writes a transcript. Checked: the
// run keeps p1's config folder to its end, its transcript lands in p1 only, the
// switch applies to the next start. Not checkable here: a real agent that
// re-reads its credential mid-run (the stand-in has none), and switching a
// running session's account (`rebind`, macOS keychain), which needs a signed-in
// Claude Code. POSIX only: the stand-in is a shell script.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { MODULES, SESSION, canaries, cli, makeHome, makeRepo, run, seedProfile, seedTranscript, takeReads } from "./privacy-fixture.mjs";

const PROFILES = ["p1", "p2"];
const RUN_SESSION = "22222222-2222-4333-8444-555555555555";
const posixOnly = process.platform === "win32" ? "the stand-in claude is a shell script" : false;

function twoProfiles(t, module) {
  const h = makeHome(t, "A");
  const { repo } = makeRepo(h);
  const p = {};
  for (const name of PROFILES) {
    const c = canaries(name);
    const config = seedProfile(h, name, { email: `${name}@example.com`, secret: c.token });
    seedTranscript(config, { cwd: repo, lines: { summary: c.subject, user: c.note, answer: `answer for ${c.note}` } });
    fs.writeFileSync(path.join(config, "history.jsonl"), `${JSON.stringify({ display: c.pool, project: repo, timestamp: Date.now() })}\n`);
    p[name] = { c, config, secrets: [c.token, c.note, c.subject, c.pool] };
  }
  // A stand-in claude: records the config folder it was given, at start and end.
  // Started with CLAUDE_PRIVACY_SWITCH set, it switches the active profile to p2
  // mid-run, then writes a transcript as a real run would.
  const log = path.join(h.base, "claude-runs.log");
  fs.writeFileSync(
    path.join(h.base, "bin", "claude"),
    `#!/bin/sh
[ -n "$CLAUDE_CONFIG_DIR" ] || exit 0
echo "start $CLAUDE_CONFIG_DIR" >> '${log}'
if [ -n "$CLAUDE_PRIVACY_SWITCH" ]; then
  '${process.execPath}' '${cli(module)}' use p2 >/dev/null 2>&1
  mkdir -p "$CLAUDE_CONFIG_DIR/projects/-run"
  printf '%s\\n' '{"type":"user","uuid":"r1","sessionId":"${RUN_SESSION}","cwd":"${repo}","timestamp":"2026-12-05T00:00:00Z","message":{"role":"user","content":[{"type":"text","text":"'"$CLAUDE_PRIVACY_SWITCH"'"}]}}' > "$CLAUDE_CONFIG_DIR/projects/-run/${RUN_SESSION}.jsonl"
fi
echo "end $CLAUDE_CONFIG_DIR" >> '${log}'
`,
    { mode: 0o755 },
  );
  const runs = () => {
    try {
      const text = fs.readFileSync(log, "utf8");
      fs.rmSync(log);
      return text.split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };
  return { h, repo, p, runs };
}

/** The commands that act for one profile. */
function scoped(module, name) {
  const list = [
    ["status", "--json"],
    ["sessions", "preview", SESSION, "--from", name],
    ["handoff", "extract", SESSION, "--from", name, "--to", "codex", "--print-only"],
    ["exec", "--", "--version"],
  ];
  if (process.platform !== "win32") list.push(["run", name, "--version"]);
  if (module === "agent-nexus") list.push(["timeline", `claude/${name}/${SESSION}`, "--json"]);
  return list;
}

/** The other profile's files a command must not open: credential, history, transcripts. */
const privateFiles = (config) => (f) => f === path.join(config, ".credentials.json") || f === path.join(config, "history.jsonl") || f.startsWith(path.join(config, "projects") + path.sep);
const real = (f) => {
  try {
    return fs.realpathSync(f);
  } catch {
    return f;
  }
};

for (const module of MODULES) {
  test(`${module}: with one profile active, its commands neither show nor open the other's credential, history or session`, { timeout: 60_000 }, (t) => {
    const { h, repo, p, runs } = twoProfiles(t, module);
    for (const [active, other] of [["p1", "p2"], ["p2", "p1"]]) {
      assert.equal(run(h, module, ["use", active], { cwd: repo }).status, 0);
      assert.equal(run(h, module, ["map", active, repo], { cwd: repo }).status, 0);
      takeReads(h);
      const outputs = [];
      const touched = [];
      for (const args of scoped(module, active)) {
        const r = run(h, module, args, { cwd: repo });
        outputs.push(r);
        touched.push(...takeReads(h).map((f) => [r.args, real(f)]));
      }
      const otherConfig = real(p[other].config);
      const opened = touched.filter(([, f]) => privateFiles(otherConfig)(f));
      assert.deepEqual(opened, [], `with ${active} active, ${other}'s private files were opened:\n${opened.map(([a, f]) => `  ${f} by ${a}`).join("\n")}`);
      const shown = outputs.flatMap((o) => p[other].secrets.filter((s) => o.out.includes(s)).map((s) => `  ${s} in output of ${o.args}`));
      assert.deepEqual(shown, [], `with ${active} active, ${other}'s canaries were shown:\n${shown.join("\n")}`);

      // Positive control: the active profile's own session and credential were read.
      const ownConfig = real(p[active].config);
      assert.ok(outputs.some((o) => o.out.includes(p[active].c.note)), `${active}'s own note is in no output`);
      assert.ok(touched.some(([, f]) => privateFiles(ownConfig)(f)), `no command opened ${active}'s own files: the read log sees nothing`);
      if (process.platform !== "win32") {
        const started = runs();
        assert.ok(started.length > 0 && started.every((l) => l.endsWith(p[active].config)), `the agent was started on another config folder:\n${started.join("\n")}`);
      }

      // Red when the guard is gone: asked for the other profile by name, the same
      // command shows its note and opens its transcript.
      const crossed = run(h, module, ["sessions", "preview", SESSION, "--from", other], { cwd: repo });
      assert.ok(crossed.out.includes(p[other].c.note), `asked for ${other} by name, preview does not show its note: this test could not go red`);
      assert.ok(takeReads(h).some((f) => privateFiles(otherConfig)(real(f))), `asked for ${other} by name, the read log shows none of its files`);
      run(h, module, ["unmap", repo], { cwd: repo });
    }
  });

  // A session id that two profiles share resolves to the active profile, and
  // the output says which other profile holds it (road-to-stores 4.1).
  test(`${module}: a session id both profiles hold, asked without --from, resolves to the active profile`, { timeout: 60_000 }, (t) => {
    const { h, repo, p } = twoProfiles(t, module);
    assert.equal(run(h, module, ["use", "p2"], { cwd: repo }).status, 0);
    const r = run(h, module, ["sessions", "preview", SESSION], { cwd: repo });
    assert.equal(r.status, 0, r.out);
    assert.ok(!r.out.includes(p.p1.c.note), `with p2 active, preview showed p1's session:\n${r.out}`);
    assert.ok(r.out.includes(p.p2.c.note), `with p2 active, preview did not show p2's own session:\n${r.out}`);
    assert.match(r.out, /"profile": "p2"/);
    assert.match(r.out, /"alsoIn": \[\s*"p1"\s*\]/, `the JSON does not name the other profile holding the id:\n${r.out}`);
    assert.match(r.out, /also in claude profile p1/, `stderr does not say the id is in another profile:\n${r.out}`);
  });

  test(`${module}: a switch during a run does not move the run's state to the new profile`, { timeout: 60_000, skip: posixOnly }, (t) => {
    const { h, repo, p, runs } = twoProfiles(t, module);
    const marker = canaries("run").note;
    assert.equal(run(h, module, ["use", "p1"], { cwd: repo }).status, 0);
    const r = run(h, module, ["run", "p1"], { cwd: repo, env: { CLAUDE_PRIVACY_SWITCH: marker } });
    assert.equal(r.status, 0, r.out);
    assert.deepEqual(runs(), [`start ${p.p1.config}`, `end ${p.p1.config}`], "the run did not keep p1's config folder");
    // The switch took effect for the next start…
    assert.match(run(h, module, ["current"], { cwd: repo }).out, /claude: p2\b/);
    assert.match(run(h, module, ["dir", "--json"], { cwd: repo }).out, /"profile": "claude\/p2"/);
    // …and the run's transcript stays with p1.
    const holds = (config) => fs.existsSync(path.join(config, "projects", "-run", `${RUN_SESSION}.jsonl`));
    assert.ok(holds(p.p1.config), "the run's transcript is not in p1");
    assert.ok(!holds(p.p2.config), "the run's transcript went to p2");
    const listed = JSON.parse(run(h, module, ["sessions", "--json"], { cwd: repo }).out).filter((s) => s.sessionId === RUN_SESSION);
    assert.deepEqual(listed.map((s) => s.profile), ["p1"]);
    const preview = run(h, module, ["sessions", "preview", RUN_SESSION], { cwd: repo });
    assert.ok(preview.out.includes(marker) && preview.out.includes('"profile": "p1"'), preview.out);
  });
}
