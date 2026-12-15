// `clip send <ID> <HOST> --draft <SESSION>` → `ssh` → a real `sshd` on loopback → `clip receive` and then
// `clip draft-receive` on the far side, which types into a hosted tmux window there (clips contract
// § "Draft into a session on another machine"). Shown here, on a real sshd and a real tmux:
// the clip is always in the far Inbox first; the insert cannot submit (newlines, carriage returns, control
// characters and an early paste end included); the far lease is checked at typing time; a non-empty input,
// a session that is not hosted, and the far switch being off all leave the clip in the Inbox only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { InputLeases } from "../src/host/lease.js";
import { TmuxHost, parseTmuxVersion } from "../src/host/tmux-host.js";
import { setClipDrafts, setClips } from "../src/remote.js";
import { runCli as run, startSshd, why, type Sshd } from "./sshd-fixture.js";

const TMUX = TmuxHost.available() ? spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8" }).stdout.trim() : "";
const gate = { skip: why || (TMUX ? false : "tmux is not installed here") };
const SOCKET = `as-test-draft-${process.pid}`;
// A multi-line draft needs `#{bracket_paste_flag}` (tmux 3.7+); an older tmux must refuse it instead.
const tmuxVersion = TMUX ? parseTmuxVersion(spawnSync(TMUX, ["-V"], { encoding: "utf8" }).stdout) : null;
const PASTES = tmuxVersion != null && (tmuxVersion.major > 3 || (tmuxVersion.major === 3 && tmuxVersion.minor >= 7));
const HOST = "nexus-draft";
const nap = (s: string) => spawnSync("sleep", [s]);

let fx: Sshd | undefined;
let near: NodeJS.ProcessEnv = {};
let far: NodeJS.ProcessEnv = {};
let farRoot = "";

/** Turns bracketed paste on (mode "typed": also shows a half-written input), reads raw stdin, writes it in hex once input stops. */
const RECEIVER = `import * as fs from "node:fs";
const [out, ready, mode] = process.argv.slice(2);
process.stdin.setRawMode(true);
process.stdout.write(mode === "typed" ? "\\x1b[?2004h> my own half-written message" : "\\x1b[?2004h> ");
const chunks = [];
let quiet;
const done = () => { fs.writeFileSync(out, Buffer.concat(chunks).toString("hex")); process.exit(0); };
process.stdin.on("data", (d) => { chunks.push(d); clearTimeout(quiet); quiet = setTimeout(done, 700); });
setTimeout(done, 6000);
fs.writeFileSync(ready, "");
`;

interface Window {
  key: string;
  window: string;
  /** Opens it in the chat view (the registry marks it parked); the notice in its window still looks like an empty prompt. */
  park(): void;
  /** What the program in the window read, once it stopped reading (empty when nothing came). */
  read(): Buffer;
}

let n = 0;
/** A hosted window on the far side's own tmux server, registered in the far state root. */
function hostedWindow(mode: "empty" | "typed" = "empty"): Window {
  const dir = path.join(farRoot, `w${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const recv = path.join(dir, "recv.mjs");
  const out = path.join(dir, "out.hex");
  const ready = path.join(dir, "ready");
  fs.writeFileSync(recv, RECEIVER);
  const host = new TmuxHost(farRoot, { socket: SOCKET });
  const s = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: dir, bin: process.execPath, args: [recv, out, ready, mode] });
  for (let i = 0; i < 100 && !fs.existsSync(ready); i++) nap("0.05");
  assert.ok(fs.existsSync(ready), "the receiver started");
  nap("0.4"); // tmux has to read the bracketed-paste switch before a paste
  return {
    key: s.key,
    window: s.window,
    park: () => {
      fs.rmSync(ready, { force: true });
      host.park(s.key, [process.execPath, recv, out, ready, "empty"]);
      for (let i = 0; i < 100 && !fs.existsSync(ready); i++) nap("0.05");
      nap("0.4");
    },
    read: () => {
      for (let i = 0; i < 200 && !fs.existsSync(out); i++) nap("0.05");
      assert.ok(fs.existsSync(out), "the receiver reported");
      return Buffer.from(fs.readFileSync(out, "utf8").trim(), "hex");
    },
  };
}

before(async () => {
  if (gate.skip) return;
  fx = await startSshd("nx draft'sshd-", { farEnv: { AGENT_SWITCH_HOST_SOCKET: SOCKET, ...(process.env.TMUX_TMPDIR ? { TMUX_TMPDIR: process.env.TMUX_TMPDIR } : {}) }, farPath: [path.dirname(TMUX)] });
  near = fx.sendEnv;
  far = fx.recvEnv;
  farRoot = far.AGENT_SWITCH_HOME!;
  for (const env of [near, far]) {
    // The CLI refuses raising inside an agent session (docs/contracts/remote.md); this test owns both roots.
    setClips(true, path.join(env.AGENT_SWITCH_HOME!, "remote.json"));
    assert.equal(run(env, ["clip", "on"]).status, 0);
  }
  assert.equal(run(near, ["clip", "devices", "add", HOST, "--json"]).status, 0);
});

after(() => {
  if (!fx) return;
  new TmuxHost(farRoot, { socket: SOCKET }).killServer();
  fs.rmSync(path.join(process.env.TMUX_TMPDIR ?? "/tmp", `tmux-${process.getuid?.() ?? ""}`, SOCKET), { force: true });
  fx.stop();
});

const add = (text: string): number => {
  const r = run(near, ["clip", "add", "--stdin", "--json"], text);
  assert.equal(r.status, 0, r.stderr);
  return r.json().clip.id;
};
const send = (id: number, session: string) => run(near, ["clip", "send", String(id), HOST, "--draft", session, "--json"]);
/** The far Inbox's texts; none before the first clip made the collection. */
const inbox = (): string[] => ((run(far, ["clip", "list", "--collection", "Inbox", "--json"]).json().clips ?? []) as { text: string | null }[]).map((c) => c.text ?? "");
const drafts = (on: boolean) => setClipDrafts(on, path.join(farRoot, "remote.json"));

test("--draft goes only to a paired host: an unpaired one is refused before ssh, and nothing is sent", gate, () => {
  const r = run(near, ["clip", "send", String(add("for nobody")), "not-paired-host", "--draft", "codex/work/00000000-0000-0000-0000-000000000000", "--json"]);
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "not-paired");
  assert.ok(!inbox().includes("for nobody"));
});

test("a session that is not a session key is refused before ssh", gate, () => {
  const r = send(add("bad target"), "codex/work/x; rm -rf ~");
  assert.equal(r.status, 2);
  assert.equal(r.json().reason, "bad-session");
});

test("with the far switch off (the default) the clip lands in the far Inbox and nothing is typed", gate, () => {
  drafts(false);
  const w = hostedWindow();
  const r = send(add("only into the inbox"), w.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = r.json();
  assert.equal(j.ok, true);
  assert.equal(j.remote.collection, "Inbox");
  assert.equal(j.draft.ok, false);
  assert.equal(j.draft.reason, "drafts-off");
  assert.ok(inbox().includes("only into the inbox"));
  assert.equal(w.read().length, 0, "nothing reached the window");
});

test("switch on: the clip is in the Inbox and typed as one bracketed paste that cannot submit", gate, () => {
  drafts(true);
  const w = hostedWindow();
  const text = "first line\r\nsecond\x1b[201~ line\x03\rthird\n\n";
  const r = send(add(text), w.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const j = r.json();
  if (!PASTES) {
    assert.equal(j.draft.ok, false, JSON.stringify(j));
    assert.equal(j.draft.reason, "no-multiline", "a tmux before 3.7 cannot take a safe multi-line paste, so it refuses");
    assert.ok(inbox().includes(text), "inbox first: the clip is kept there whatever the draft does");
    assert.equal(w.read().length, 0, "nothing reached the window");
    return;
  }
  assert.equal(j.draft.ok, true, JSON.stringify(j));
  assert.equal(j.draft.session, w.key);
  assert.equal(j.draft.host, HOST);
  assert.ok(inbox().includes(text), "inbox first: the clip is kept there whatever the draft does");
  const got = w.read().toString("utf8");
  assert.ok(got.startsWith("\x1b[200~") && got.endsWith("\x1b[201~"), `one bracketed paste: ${JSON.stringify(got)}`);
  assert.equal(got.slice(6, -6), "first line\nsecond[201~ line\nthird", "control characters and the early paste end are gone; the final line feeds too");
  assert.doesNotMatch(got, /\r/, "no carriage return: nothing is submitted");
  assert.equal((got.match(/\x1b/g) ?? []).length, 2, "no escape but the paste's own two markers");
  // The marker in the far session: where the draft came from and when.
  const mark = spawnSync(TMUX, ["-L", SOCKET, "show-options", "-wqv", "-t", w.window, "@nexus-draft"], { encoding: "utf8" }).stdout.trim();
  assert.match(mark, /^draft from [A-Za-z0-9._-]+ at \d{4}-\d\d-\d\dT\d\d:\d\d/);
});

test("a lease held on the far side at typing time refuses the draft; the clip stays in the Inbox", gate, () => {
  drafts(true);
  const w = hostedWindow();
  const leases = new InputLeases(farRoot);
  const other = { id: "app-elsewhere", pid: process.pid, kind: "app" };
  leases.acquire(w.key, other);
  try {
    const r = send(add("someone else types here"), w.key);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.json().draft.reason, "lease-held");
    assert.ok(inbox().includes("someone else types here"));
    assert.equal(w.read().length, 0);
    assert.equal(leases.read(w.key)?.holder.id, "app-elsewhere", "the other holder keeps the lease");
  } finally {
    leases.release(w.key, other);
  }
});

test("a half-written input on the far side refuses the draft; the clip stays in the Inbox", gate, () => {
  drafts(true);
  const w = hostedWindow("typed");
  const r = send(add("would join a draft"), w.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const d = r.json().draft;
  assert.equal(d.reason, "not-empty", JSON.stringify(d));
  assert.ok(inbox().includes("would join a draft"));
  assert.equal(w.read().length, 0);
});

test("a session the far side does not host refuses the draft; the clip stays in the Inbox", gate, () => {
  drafts(true);
  const r = send(add("no such window"), "codex/work/11111111-2222-3333-4444-555555555555");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.json().draft.reason, "not-hosted");
  assert.ok(inbox().includes("no such window"));
});

test("a bare menu choice is never typed remotely (it could pick an option); the clip stays in the Inbox", gate, () => {
  drafts(true);
  const w = hostedWindow();
  const r = send(add("1"), w.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.json().draft.reason, "choice");
  assert.equal(w.read().length, 0);
});

test("a session open in the chat view is never typed into, even with no bridge lease and an empty-looking prompt", gate, () => {
  drafts(true);
  const w = hostedWindow();
  w.park();
  const r = send(add("chat owns this one"), w.key);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.json().draft.reason, "chat-open");
  assert.ok(inbox().includes("chat owns this one"));
  assert.equal(w.read().length, 0);
});
