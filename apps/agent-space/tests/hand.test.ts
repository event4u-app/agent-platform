// Roadmap 2.1 and 2.2: `hand` writes a copy into a repository's agents/tmp/ with a
// handoff id, an intent and a receipt; `list` reports where each copy went.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { createHash } from "node:crypto";

import { handedTo } from "../src/hand.js";
import { scanText } from "../src/vendor/secret-guard/index.js";
import { FIXTURES, filesBelow, json, lf, REPO_ROOT, run, snapshotFiles, tempDir, tempHome, vaultDir } from "./helpers.js";

const sha = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");

/** Git in a test never reads the person's global or system config. */
function gitEnv(dir: string): Record<string, string> {
  return { GIT_CONFIG_GLOBAL: path.join(dir, "no-such-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
}

function git(repo: string, env: Record<string, string>, ...args: string[]): void {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
}

interface Fixture {
  readonly home: string;
  readonly repo: string;
  readonly env: Record<string, string>;
}

/** A Space home and a fresh Git work tree beside it; `ignore` writes .gitignore with agents/tmp/. */
function setup(t: { after: (fn: () => void) => void }, ignore = true): Fixture {
  const home = tempHome(t);
  const repo = path.join(tempDir(t, "space-repo-"), "repo");
  fs.mkdirSync(repo);
  const env = gitEnv(path.dirname(repo));
  git(repo, env, "init", "-q", "--template=");
  if (ignore) fs.writeFileSync(path.join(repo, ".gitignore"), "agents/tmp/\n");
  return { home, repo, env };
}

const add = (f: Fixture, ...args: string[]): string => {
  const r = run(f.home, ["add", "--kind", "note", "--title", "Widget notes", "--body", "Line one\nLine two", "--json", ...args], { env: f.env });
  assert.equal(r.status, 0, r.stderr);
  return json(r).id as string;
};

const hand = (f: Fixture, id: string, ...args: string[]) => run(f.home, ["hand", id, "--repo", f.repo, "--as", "note", ...args], { env: f.env });

const copyPath = (f: Fixture, id: string, intent = "note"): string => path.join(f.repo, "agents", "tmp", `space-${id}-${intent}.md`);
const receipts = (f: Fixture): string[] => filesBelow(path.join(f.home, "handoffs"));
const tryLink = (target: string, at: string): boolean => {
  try {
    fs.symlinkSync(target, at, "dir");
    return true;
  } catch {
    assert.equal(process.platform, "win32", "symlink creation failed off Windows");
    return false;
  }
};

const corpusModule = await import(pathToFileURL(path.join(REPO_ROOT, "tests", "fixtures", "secrets", "corpus.mjs")).href);
const pat = (corpusModule.loadCorpus() as { name: string; text: string }[]).find((x) => x.name === "github-pat")!.text;
/** The token the detector reports in the github-pat fixture. */
const token = ((): string => {
  const hit = scanText(pat).find((x) => x.confidence === "high")!;
  const rest = (pat.split("\n")[hit.line - 1] ?? "").slice(hit.column - 1);
  const stop = rest.search(/[\s"'`]/);
  return stop < 0 ? rest : rest.slice(0, stop);
})();

test("the preview writes nothing; --confirm writes one copy and one receipt", (t) => {
  const f = setup(t);
  const id = add(f);
  const before = [snapshotFiles(f.home), snapshotFiles(f.repo)];
  const preview = hand(f, id, "--json");
  assert.equal(preview.status, 0, preview.stderr);
  const p = json(preview);
  assert.equal(p.contract, 1);
  assert.equal(p.written, false);
  assert.equal(p.already, false);
  assert.match(p.handoff, /^h-[0-9a-f]{12}$/);
  assert.equal(p.file, `agents/tmp/space-${id}-note.md`);
  assert.equal(p.repo, fs.realpathSync.native(f.repo));
  assert.deepEqual(p.guard, { ok: true });
  assert.equal(p.binding, null);
  assert.equal(p.taint, null);
  assert.deepEqual([snapshotFiles(f.home), snapshotFiles(f.repo)], before, "the preview wrote something");
  const human = hand(f, id);
  assert.match(human.stdout, new RegExp(`Run the same command with --confirm --if-hash ${p.entry_hash} to write this\\.`));
  assert.match(human.stdout, /# Widget notes/);

  const first = json(hand(f, id, "--confirm", "--json"));
  assert.equal(first.written, true);
  assert.equal(first.already, false);
  assert.equal(first.handoff, p.handoff);
  const text = lf(fs.readFileSync(copyPath(f, id), "utf8"));
  assert.match(text, new RegExp(`^---\\nspace_handoff: ${p.handoff}\\nspace_entry: ${id}\\nintent: note\\nhanded: \\d{4}-\\d{2}-\\d{2}T[^\\n]+Z\\n---\\n# Widget notes\\n\\nLine one\\nLine two\\n$`));
  const receipt = JSON.parse(fs.readFileSync(path.join(f.home, "handoffs", `${p.handoff}.json`), "utf8"));
  assert.deepEqual(Object.keys(receipt).sort(), ["at", "copy_hash", "entry", "entry_hash", "file", "handoff", "intent", "repo", "schema", "vault"]);
  assert.equal(receipt.repo, p.repo);
  assert.equal(receipt.file, p.file);
  assert.equal(receipt.copy_hash, sha(fs.readFileSync(copyPath(f, id))));
  assert.equal(receipt.entry_hash, p.entry_hash, "entry_hash is the content hash the preview showed");
  assert.notEqual(receipt.entry_hash, json(run(f.home, ["show", id, "--json"])).hash, "a content hash, not the file's bytes (handed: and updated: left out)");
  const entry = json(run(f.home, ["show", id, "--json"]));
  assert.deepEqual(entry.header.handed, [p.handoff]);
  assert.doesNotMatch(fs.readFileSync(path.join(vaultDir(f.home), "items", `${id}.md`), "utf8"), new RegExp(path.basename(f.repo) + "/"), "the entry holds ids, never a path");

  const second = hand(f, id, "--confirm", "--json");
  assert.equal(second.status, 0, second.stderr);
  assert.equal(json(second).already, true);
  assert.equal(json(second).written, false);
  assert.deepEqual(fs.readdirSync(path.join(f.repo, "agents", "tmp")), [`space-${id}-note.md`]);
  assert.equal(receipts(f).length, 1);
  assert.deepEqual(json(run(f.home, ["show", id, "--json"])).header.handed, [p.handoff]);
});

test("a target Git does not ignore is refused and nothing is written", (t) => {
  const f = setup(t, false);
  const id = add(f);
  const r = hand(f, id, "--confirm");
  assert.notEqual(r.status, 0);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /add agents\/tmp\/ to \.gitignore/);
  assert.equal(fs.existsSync(path.join(f.repo, "agents")), false);
  assert.deepEqual(receipts(f), []);
});

test("a tracked target, and an existing copy without a receipt, are refused and kept", (t) => {
  const f = setup(t);
  const id = add(f);
  fs.mkdirSync(path.join(f.repo, "agents", "tmp"), { recursive: true });
  fs.writeFileSync(copyPath(f, id), "mine\n");
  const untracked = hand(f, id, "--confirm");
  assert.equal(untracked.status, 2, untracked.stderr);
  assert.match(untracked.stderr, /exists/);
  git(f.repo, f.env, "add", "-f", `agents/tmp/space-${id}-note.md`);
  const tracked = hand(f, id, "--confirm");
  assert.equal(tracked.status, 2, tracked.stderr);
  assert.match(tracked.stderr, /tracked/);
  assert.equal(fs.readFileSync(copyPath(f, id), "utf8"), "mine\n");
  assert.deepEqual(receipts(f), []);
});

test("a guard hit is shown masked in the preview and refuses the hand (exit 4)", (t) => {
  const f = setup(t);
  const id = add(f);
  // Planted as an outside edit would: straight into the entry file.
  const file = path.join(vaultDir(f.home), "items", `${id}.md`);
  fs.appendFileSync(file, `${pat}\n`);
  // Positive control: the token is really in the text and the detector sees it.
  assert.ok(token.length >= 8);
  assert.ok(fs.readFileSync(file, "utf8").includes(token));
  assert.ok(scanText(fs.readFileSync(file, "utf8")).some((x) => x.confidence === "high"));

  const preview = hand(f, id, "--json");
  assert.equal(preview.status, 0, preview.stderr);
  const p = json(preview);
  assert.equal(p.guard.ok, false);
  assert.ok(p.guard.findings.length > 0);
  for (const x of p.guard.findings) assert.deepEqual(Object.keys(x).sort(), ["column", "kind", "line", "rule"]);
  assert.ok(!preview.stdout.includes(token), "the JSON preview echoed the token");
  assert.match(p.preview, /<masked: \d+ lines withheld because the guard found a credential>/);
  const human = hand(f, id);
  assert.equal(human.status, 0);
  assert.ok(!human.stdout.includes(token) && !human.stderr.includes(token), "the human preview echoed the token");
  assert.match(human.stdout, /<masked: \d+ lines withheld/);
  assert.match(human.stdout, /rule /);

  const before = fs.readFileSync(file, "utf8");
  const confirm = hand(f, id, "--confirm");
  assert.equal(confirm.status, 4, confirm.stderr);
  assert.ok(!confirm.stderr.includes(token));
  assert.equal(fs.existsSync(copyPath(f, id)), false);
  assert.equal(fs.existsSync(path.join(f.repo, "agents")), false);
  assert.deepEqual(receipts(f), []);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("a guard hit only in a header field the copy leaves out refuses before the copy lands", (t) => {
  const f = setup(t);
  const id = add(f);
  const file = path.join(vaultDir(f.home), "items", `${id}.md`);
  // An outside edit puts the token into an extra header field; the copy holds title and body only.
  const text = fs.readFileSync(file, "utf8").replace(/\n---\n/, `\nextra: ${token}\n---\n`);
  fs.writeFileSync(file, text);
  assert.ok(scanText(text).some((x) => x.confidence === "high"), "positive control: the planted token is found");
  const confirm = hand(f, id, "--confirm");
  assert.equal(confirm.status, 4, confirm.stderr);
  assert.ok(!confirm.stderr.includes(token));
  assert.equal(fs.existsSync(copyPath(f, id)), false);
  assert.deepEqual(receipts(f), []);
  assert.equal(fs.readFileSync(file, "utf8"), text);
});

test("taint is shown in the preview and does not refuse; a shared entry's binding travels", (t) => {
  const f = setup(t);
  const id = add(f, "--set", "taint=session");
  const p = json(hand(f, id, "--json"));
  assert.equal(p.taint, "session");
  assert.match(hand(f, id).stdout, /taint: session/);
  const done = json(hand(f, id, "--confirm", "--json"));
  assert.equal(done.written, true);
  assert.match(lf(fs.readFileSync(copyPath(f, id), "utf8")), /\ntaint: session\n/);

  const shared = add(f, "--zone", "shared", "--owner", "--project", "widget-app");
  const s = json(hand(f, shared, "--confirm", "--json"));
  assert.deepEqual(s.binding, { project: "widget-app" });
  assert.match(lf(fs.readFileSync(copyPath(f, shared), "utf8")), /\nproject: widget-app\n/);
  assert.deepEqual(json(run(f.home, ["show", shared, "--json"])).header.handed, [s.handoff]);
});

test("a symlinked agents/ or agents/tmp/ is refused and nothing lands behind it", (t) => {
  const f = setup(t);
  const id = add(f);
  const outside = tempDir(t, "space-outside-");
  if (!tryLink(outside, path.join(f.repo, "agents"))) return;
  const r = hand(f, id, "--confirm");
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
  fs.rmSync(path.join(f.repo, "agents"));
  fs.mkdirSync(path.join(f.repo, "agents"));
  if (!tryLink(outside, path.join(f.repo, "agents", "tmp"))) return;
  const r2 = hand(f, id, "--confirm");
  assert.equal(r2.status, 2, r2.stderr);
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.deepEqual(receipts(f), []);
});

test("a repository path below the top of the work tree, or no work tree, is refused", (t) => {
  const f = setup(t);
  const id = add(f);
  fs.mkdirSync(path.join(f.repo, "sub"));
  const r = run(f.home, ["hand", id, "--repo", path.join(f.repo, "sub"), "--as", "note", "--confirm"], { env: f.env });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /top of a Git work tree/);
  assert.equal(fs.existsSync(path.join(f.repo, "sub", "agents")), false);
  const plain = tempDir(t, "space-plain-");
  assert.equal(run(f.home, ["hand", id, "--repo", plain, "--as", "note", "--confirm"], { env: f.env }).status, 2);
  assert.equal(run(f.home, ["hand", id, "--repo", path.join(plain, "missing"), "--as", "note"], { env: f.env }).status, 2);
  assert.equal(run(f.home, ["hand", id, "--repo", f.repo, "--as", "page"], { env: f.env }).status, 2);
  assert.deepEqual(filesBelow(plain), []);
});

test("hand --undo removes the receipt, the id and an unchanged copy; a changed or consumed copy is left and named", (t) => {
  const f = setup(t);
  const [a, b, c] = [add(f), add(f), add(f)];
  const hid = (id: string): string => json(hand(f, id, "--confirm", "--json")).handoff;
  const [ha, hb, hc] = [hid(a), hid(b), hid(c)];

  const undoA = run(f.home, ["hand", "--undo", ha, "--json"]);
  assert.equal(undoA.status, 0, undoA.stderr);
  const ua = json(undoA);
  assert.equal(ua.contract, 1);
  assert.equal(ua.handoff, ha);
  assert.equal(ua.copy, "removed");
  assert.equal(fs.existsSync(copyPath(f, a)), false);
  assert.equal(fs.existsSync(path.join(f.home, "handoffs", `${ha}.json`)), false);
  assert.equal(json(run(f.home, ["show", a, "--json"])).header.handed, undefined);

  fs.appendFileSync(copyPath(f, b), "the repo's own addition\n");
  const ub = json(run(f.home, ["hand", "--undo", hb, "--json"]));
  assert.equal(ub.copy, "changed");
  assert.ok(fs.existsSync(copyPath(f, b)), "a changed copy is left alone");
  assert.match(run(f.home, ["list"]).stdout, new RegExp(b));
  assert.match(lf(fs.readFileSync(copyPath(f, b), "utf8")), /the repo's own addition/);

  fs.mkdirSync(path.join(f.repo, "agents", "tmp.old"));
  const consumed = path.join(f.repo, "agents", "tmp.old", `space-${c}-note.md`);
  fs.renameSync(copyPath(f, c), consumed);
  const human = run(f.home, ["hand", "--undo", hc]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /consumed/);
  assert.match(human.stdout, /tmp\.old/);
  assert.ok(fs.existsSync(consumed), "a consumed copy is left alone");
  assert.deepEqual(receipts(f), []);

  assert.equal(run(f.home, ["hand", "--undo", hc]).status, 1, "a second undo finds no receipt");
  assert.equal(run(f.home, ["hand", "--undo", "../evil"]).status, 2);
  assert.equal(run(f.home, ["hand", "--undo", ha, "--repo", f.repo]).status, 2, "--undo takes no other option");
});

test("handedTo returns this machine's receipts for one repository and writes nothing", (t) => {
  const f = setup(t);
  const [a, b] = [add(f), add(f)];
  for (const id of [a, b]) hand(f, id, "--confirm");
  const before = snapshotFiles(f.home);
  const env = { EVENT4U_SPACE_HOME: f.home };
  const got = handedTo(env, fs.realpathSync.native(f.repo));
  assert.deepEqual(got.map((r) => r.entry).sort(), [a, b].sort());
  for (const r of got) {
    assert.match(r.handoff, /^h-[0-9a-f]{12}$/);
    assert.match(r.entry_hash, /^[0-9a-f]{64}$/);
    assert.match(r.copy_hash, /^[0-9a-f]{64}$/);
  }
  assert.deepEqual(handedTo(env, tempDir(t, "space-other-")), []);
  assert.deepEqual(handedTo({ EVENT4U_SPACE_HOME: path.join(tempDir(t), "none") }, f.repo), []);
  assert.deepEqual(snapshotFiles(f.home), before);
});

test("list reports each handoff present, consumed, gone or elsewhere; --unhanded and --handed-to filter", (t) => {
  const f = setup(t);
  const [a, b, c] = [add(f), add(f), add(f)];
  const plain = add(f);
  const far = add(f, "--set", 'handed=["h-0123456789ab"]');
  const ids = new Map<string, string>();
  for (const id of [a, b, c]) ids.set(id, json(hand(f, id, "--confirm", "--json")).handoff);
  fs.mkdirSync(path.join(f.repo, "agents", "tmp.old"));
  fs.renameSync(copyPath(f, b), path.join(f.repo, "agents", "tmp.old", `space-${b}-note.md`));
  fs.rmSync(copyPath(f, c));

  const listed = json(run(f.home, ["list", "--json"], { env: f.env }));
  const by = new Map<string, any>(listed.entries.map((e: any) => [e.id, e]));
  const one = (id: string) => by.get(id).handed[0];
  assert.equal(one(a).state, "present");
  assert.equal(one(b).state, "consumed");
  assert.equal(one(c).state, "gone");
  assert.deepEqual(one(far), { handoff: "h-0123456789ab", state: "elsewhere" });
  assert.deepEqual(Object.keys(one(a)).sort(), ["at", "file", "handoff", "intent", "repo", "state"]);
  assert.equal(one(a).handoff, ids.get(a));
  assert.equal(one(a).repo, fs.realpathSync.native(f.repo));
  assert.equal(by.get(plain).handed, undefined);

  assert.deepEqual(json(run(f.home, ["list", "--unhanded", "--json"])).entries.map((e: any) => e.id), [plain]);
  assert.deepEqual(json(run(f.home, ["list", "--handed-to", f.repo, "--json"])).entries.map((e: any) => e.id), [a, b, c].sort());
  assert.deepEqual(json(run(f.home, ["list", "--handed-to", tempDir(t, "space-other-"), "--json"])).entries, []);
  assert.match(run(f.home, ["list"]).stdout, new RegExp(`${a}.*handed`));
});

// ---- review findings ------------------------------------------------------------------

const RACE = path.join(FIXTURES, "race-copy.mjs");
const pem = (corpusModule.loadCorpus() as { name: string; text: string }[]).find((x) => x.name === "pem-rsa-private-key")!.text;
const PEM_PAYLOAD = "RkFLRS1maXh0dXJlLW5vdC1hLWtleQ";

test("finding 1: --confirm --if-hash refuses (exit 3, nothing written) when the entry changed after the preview", (t) => {
  const f = setup(t);
  const id = add(f);
  const p = json(hand(f, id, "--json"));
  assert.match(p.entry_hash, /^[0-9a-f]{64}$/);
  assert.match(hand(f, id).stdout, new RegExp(`--confirm --if-hash ${p.entry_hash}`), "the human preview names the hash to confirm with");
  run(f.home, ["edit", id, "--body", "Edited after the preview"], { env: f.env });
  const r = hand(f, id, "--confirm", "--if-hash", p.entry_hash);
  assert.equal(r.status, 3, r.stderr);
  assert.equal(fs.existsSync(copyPath(f, id)), false);
  assert.deepEqual(receipts(f), []);
  assert.equal(json(run(f.home, ["show", id, "--json"])).header.handed, undefined);
  const again = json(hand(f, id, "--json"));
  assert.notEqual(again.entry_hash, p.entry_hash);
  const done = json(hand(f, id, "--confirm", "--if-hash", again.entry_hash, "--json"));
  assert.equal(done.written, true);
  assert.match(lf(fs.readFileSync(copyPath(f, id), "utf8")), /Edited after the preview/);
  const receipt = JSON.parse(fs.readFileSync(path.join(f.home, "handoffs", `${done.handoff}.json`), "utf8"));
  assert.equal(receipt.entry_hash, again.entry_hash, "the receipt's entry_hash is the preview's content hash");
  assert.equal(hand(f, id, "--if-hash", again.entry_hash).status, 2, "--if-hash goes with --confirm");
});

test("finding 2: hand --undo does not delete through a symlinked agents/tmp/ or agents/", (t) => {
  if (process.platform === "win32") return;
  for (const swap of ["tmp", "agents"] as const) {
    const f = setup(t);
    const id = add(f);
    const hid = json(hand(f, id, "--confirm", "--json")).handoff;
    const bytes = fs.readFileSync(copyPath(f, id));
    const outside = tempDir(t, "space-outside-");
    if (swap === "tmp") {
      fs.writeFileSync(path.join(outside, `space-${id}-note.md`), bytes);
      fs.renameSync(path.join(f.repo, "agents", "tmp"), path.join(f.repo, "agents", "tmp-real"));
      fs.symlinkSync(outside, path.join(f.repo, "agents", "tmp"), "dir");
    } else {
      fs.mkdirSync(path.join(outside, "tmp"));
      fs.writeFileSync(path.join(outside, "tmp", `space-${id}-note.md`), bytes);
      fs.renameSync(path.join(f.repo, "agents"), path.join(f.repo, "agents-real"));
      fs.symlinkSync(outside, path.join(f.repo, "agents"), "dir");
    }
    const victim = swap === "tmp" ? path.join(outside, `space-${id}-note.md`) : path.join(outside, "tmp", `space-${id}-note.md`);
    const u = run(f.home, ["hand", "--undo", hid, "--json"]);
    assert.equal(u.status, 0, u.stderr);
    assert.ok(fs.existsSync(victim), `undo deleted a file behind the symlinked ${swap}`);
    assert.equal(json(u).copy, "left");
    assert.equal(json(u).left, copyPath(f, id));
    assert.match(run(f.home, ["hand", "--undo", hid]).stderr + "", /no receipt/, "the receipt went");
  }
});

test("finding 3: a preview with a guard hit withholds the whole body (PEM payload lines included)", (t) => {
  const f = setup(t);
  const id = add(f);
  const file = path.join(vaultDir(f.home), "items", `${id}.md`);
  fs.appendFileSync(file, `${pem}\n`);
  // Positive control: the payload is in the entry, and the guard reports a finding.
  assert.ok(fs.readFileSync(file, "utf8").includes(PEM_PAYLOAD));
  assert.ok(scanText(fs.readFileSync(file, "utf8")).some((x) => x.confidence === "high"));
  const j = hand(f, id, "--json");
  const human = hand(f, id);
  for (const r of [j, human]) {
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!r.stdout.includes(PEM_PAYLOAD), "the preview echoed the PEM payload");
    assert.ok(!r.stdout.includes("Line one"), "the body is withheld whole");
    assert.match(r.stdout, /<masked: \d+ lines withheld because the guard found a credential>/);
    assert.match(r.stdout, /space_handoff: h-[0-9a-f]{12}/, "the copy's header lines stay");
  }
  assert.equal(json(j).guard.ok, false);
  const lines = lf(json(j).preview).split("\n");
  assert.equal(lines.filter((l) => l.startsWith("<masked")).length, 1);
});

test("finding 4: a file that appears at the copy's name before it is published is not overwritten", (t) => {
  const f = setup(t);
  const id = add(f);
  const r = run(f.home, ["hand", id, "--repo", f.repo, "--as", "note", "--confirm"], { env: { ...f.env, SPACE_RACE: "dest" }, preload: RACE });
  assert.equal(r.status, 2, r.stderr);
  assert.equal(fs.readFileSync(copyPath(f, id), "utf8"), "theirs\n");
  assert.deepEqual(fs.readdirSync(path.join(f.repo, "agents", "tmp")), [`space-${id}-note.md`], "no temp file left");
  assert.deepEqual(receipts(f), []);
  assert.equal(json(run(f.home, ["show", id, "--json"])).header.handed, undefined);
});

test("finding 4: agents/tmp/ swapped for a symlink while the copy is written puts nothing outside the repository", (t) => {
  if (process.platform === "win32") return;
  const f = setup(t);
  const id = add(f);
  const outside = tempDir(t, "space-outside-");
  const r = run(f.home, ["hand", id, "--repo", f.repo, "--as", "note", "--confirm"], { env: { ...f.env, SPACE_RACE: "swap", SPACE_RACE_OUTSIDE: outside }, preload: RACE });
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(fs.readdirSync(outside), [], "a file landed outside the repository");
  assert.deepEqual(receipts(f), []);
});

test("finding 5: a failure after the copy can be finished by a retry and undone", (t) => {
  const f = setup(t);
  const id = add(f);
  // The receipt cannot be written: nothing may land in the repository.
  const blocked = run(f.home, ["hand", id, "--repo", f.repo, "--as", "note", "--confirm"], { env: { ...f.env, SPACE_RACE: "receipt" }, preload: RACE });
  assert.notEqual(blocked.status, 0, blocked.stdout);
  assert.match(blocked.stderr, /EACCES/, "positive control: the receipt write failed");
  assert.equal(fs.existsSync(copyPath(f, id)), false, "a copy landed without a receipt");
  const ok = hand(f, id, "--confirm", "--json");
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(json(ok).written, true);

  // The entry's bookkeeping edit fails after the copy landed, and then the copy is lost.
  const g = add(f);
  const lock = path.join(vaultDir(f.home), "items", `${g}.md.lock`);
  fs.writeFileSync(lock, "not a lock\n");
  const half = hand(f, g, "--confirm");
  assert.equal(half.status, 3, half.stderr);
  fs.rmSync(lock);
  fs.rmSync(copyPath(f, g));
  const retry = hand(f, g, "--confirm", "--json");
  assert.equal(retry.status, 0, retry.stderr);
  assert.ok(fs.existsSync(copyPath(f, g)), "the retry rewrote the missing copy");
  const hid = json(retry).handoff;
  const receipt = JSON.parse(fs.readFileSync(path.join(f.home, "handoffs", `${hid}.json`), "utf8"));
  assert.equal(receipt.copy_hash, sha(fs.readFileSync(copyPath(f, g))));
  assert.deepEqual(json(run(f.home, ["show", g, "--json"])).header.handed, [hid]);
  assert.equal(json(run(f.home, ["hand", "--undo", hid, "--json"])).copy, "removed");

  // A receipt whose copy never landed: undo still works.
  const k = add(f);
  const lk = path.join(vaultDir(f.home), "items", `${k}.md.lock`);
  fs.writeFileSync(lk, "not a lock\n");
  const hk = json(hand(f, k, "--json")).handoff;
  assert.equal(hand(f, k, "--confirm").status, 3);
  fs.rmSync(lk);
  fs.rmSync(copyPath(f, k));
  const uk = run(f.home, ["hand", "--undo", hk, "--json"]);
  assert.equal(uk.status, 0, uk.stderr);
  assert.equal(json(uk).copy, "gone");
});

test("finding 7: an ignore rule only in the person's global excludes file does not count", (t) => {
  const f = setup(t, false);
  const id = add(f);
  const dir = path.dirname(f.repo);
  fs.writeFileSync(path.join(dir, "global-excludes"), "agents/tmp/\n");
  const gc = path.join(dir, "gitconfig-with-excludes");
  fs.writeFileSync(gc, `[core]\n\texcludesFile = ${path.join(dir, "global-excludes").split(path.sep).join("/")}\n`);
  const env = { ...f.env, GIT_CONFIG_GLOBAL: gc };
  const r = run(f.home, ["hand", id, "--repo", f.repo, "--as", "note", "--confirm"], { env });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /add agents\/tmp\/ to \.gitignore/);
  assert.equal(fs.existsSync(copyPath(f, id)), false);
  assert.deepEqual(receipts(f), []);
});
