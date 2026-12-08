import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { cleanForTerminal } from "../src/clips/terminal-text.js";
import { InputLeases, NotHolder, TypeFailed } from "../src/host/lease.js";
import { promptDraft } from "../src/host/prompt.js";
import { parseTmuxVersion, TmuxHost } from "../src/host/tmux-host.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-clips-term-"));
const app = { id: "app-1", pid: process.pid, kind: "app" };
const gate = { skip: TmuxHost.available() ? false : "tmux is not installed here" };
const nap = (s: string) => spawnSync("sleep", [s]);

/** A program that turns bracketed paste on (unless told "plain"; "menu" also draws an open menu), reads raw stdin and writes what came, in hex, once input stops. */
const RECEIVER = `import * as fs from "node:fs";
const [out, ready, mode] = process.argv.slice(2);
process.stdin.setRawMode(true);
process.stdout.write(mode === "plain" ? "> " : mode === "menu" ? "\\x1b[?2004hDo you want to proceed?\\r\\n\\u276f 1. Yes\\r\\n  2. No\\r\\n" : "\\x1b[?2004h> ");
const chunks = [];
let quiet;
const done = () => { fs.writeFileSync(out, Buffer.concat(chunks).toString("hex")); process.exit(0); };
process.stdin.on("data", (d) => { chunks.push(d); clearTimeout(quiet); quiet = setTimeout(done, 700); });
setTimeout(done, 8000);
fs.writeFileSync(ready, "");
`;

/** Starts the receiver in a hosted window on a private server, delivers, returns the raw bytes it read. */
function received(deliver: (host: TmuxHost, key: string, leases: InputLeases) => void, mode: "bracketed" | "plain" | "menu" = "bracketed"): Buffer {
  const root = tmp();
  const recv = path.join(root, "recv.mjs");
  const out = path.join(root, "out.hex");
  const ready = path.join(root, "ready");
  fs.writeFileSync(recv, RECEIVER);
  const socket = `as-test-clips-${process.pid}`;
  const host = new TmuxHost(root, { socket });
  try {
    const s = host.start({ provider: "codex", account: "work", configDir: "/cfg", cwd: root, bin: process.execPath, args: [recv, out, ready, mode] });
    for (let i = 0; i < 100 && !fs.existsSync(ready); i++) nap("0.05");
    assert.ok(fs.existsSync(ready), "the receiver started");
    nap("0.3"); // tmux has to read the bracketed-paste switch before the paste
    const leases = new InputLeases(root);
    leases.acquire(s.key, app);
    deliver(host, s.key, leases);
    for (let i = 0; i < 200 && !fs.existsSync(out); i++) nap("0.05");
    assert.ok(fs.existsSync(out), "the receiver reported");
    return Buffer.from(fs.readFileSync(out, "utf8").trim(), "hex");
  } finally {
    host.killServer();
    // kill-server leaves the socket file behind.
    fs.rmSync(path.join(process.env.TMUX_TMPDIR ?? "/tmp", `tmux-${process.getuid?.() ?? ""}`, socket), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const THREE = "first line\nsecond line\nthird line";

function assertOnePaste(bytes: Buffer) {
  const s = bytes.toString("utf8");
  assert.ok(s.startsWith("\x1b[200~"), `starts with the paste start marker: ${JSON.stringify(s)}`);
  assert.ok(s.endsWith("\x1b[201~"), `ends with the paste end marker: ${JSON.stringify(s)}`);
  const inner = s.slice(6, -6);
  assert.equal(inner, THREE);
  assert.doesNotMatch(s, /\r/, "no carriage return: nothing is submitted");
}

test("cleanForTerminal: escape sequences lose their ESC, so none reaches the program", () => {
  assert.equal(cleanForTerminal("a\x1b[201~b"), "a[201~b", "no early end of a bracketed paste");
  assert.equal(cleanForTerminal("\x1b]0;title\x07x"), "]0;titlex");
  assert.equal(cleanForTerminal("\x1b[2J\x1bc"), "[2Jc");
});

test("cleanForTerminal: carriage returns become line feeds; C0 except tab and line feed, DEL and C1 go", () => {
  assert.equal(cleanForTerminal("a\r\nb\rc\nd"), "a\nb\nc\nd");
  assert.equal(cleanForTerminal("x\x03y\x04z\x00\x08\x0b\x0c\x1f"), "xyz");
  assert.equal(cleanForTerminal("del\x7f"), "del");
  assert.equal(cleanForTerminal("\x9b201~\x80\x85\x9f!"), "201~!", "C1 CSI and the rest of C1");
  assert.equal(cleanForTerminal("\tkeep\ttabs\nand lines\n"), "\tkeep\ttabs\nand lines\n");
  assert.equal(cleanForTerminal("Grüße ✓ 漢字 🙂  nbsp"), "Grüße ✓ 漢字 🙂  nbsp", "printable Unicode stays");
  assert.equal(cleanForTerminal(""), "");
});

/** The format paste reads first: the active pane's id and the version of the tmux SERVER (not of the client binary). */
const PANE_AND_VERSION = "#{pane_id} #{version}";

/** The answer a fake tmux gives a `display-message -p` read: pane id and server version, or the pane's bracketed-paste flag. */
const display = (args: string[], pane: string, flag: string, server = "3.7b") =>
  args.at(-1) === PANE_AND_VERSION ? `${pane.trim()} ${server}\n` : flag;

/** A tmux command string split as tmux splits it: words, single-quoted parts kept whole, a lone `;` between commands. */
function commands(s: string): string[][] {
  const out: string[][] = [[]];
  let word: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      word = (word ?? "") + s.slice(i + 1, end);
      i = end;
    } else if (/\s/.test(c)) {
      if (word !== null) out.at(-1)!.push(word);
      word = null;
    } else word = (word ?? "") + c;
  }
  if (word !== null) out.at(-1)!.push(word);
  return out.flatMap((words) => {
    const split: string[][] = [[]];
    for (const w of words) w === ";" ? split.push([]) : split.at(-1)!.push(w);
    return split.filter((c) => c.length);
  });
}

/** What the fake server knows when it evaluates a condition: the pane's bracketed-paste flag, and whether its screen shows a menu. */
interface ServerFacts { flag: string; menu: boolean }

/**
 * How a fake tmux server runs `if-shell -F <condition> <then> <else>`: `#{bracket_paste_flag}` is true when the flag is
 * neither empty nor 0 (tmux's -F rule), the screen search (`#{C/r:…}`) is true when the screen shows a menu. The chosen
 * branch runs: a nested if-shell recursively, each `display-message -p <text>` prints, anything else goes to `effect`.
 */
function ifShell(args: string[], facts: ServerFacts, effect: (cmd: string[]) => void = () => {}): { branch: string; out: string } {
  // if-shell -F -t <pane> <condition> <then> [else]
  const [cond, then, otherwise = ""] = args.slice(4);
  let truth: boolean;
  if (cond === "#{bracket_paste_flag}") truth = facts.flag.trim() !== "" && facts.flag.trim() !== "0";
  else if (cond.includes("#{C/r:")) truth = facts.menu;
  else throw new Error(`the fake server does not know the condition ${cond}`);
  const branch = truth ? then : otherwise;
  let out = "";
  for (const cmd of commands(branch)) {
    if (cmd[0] === "if-shell") out += ifShell(cmd, facts, effect).out;
    else if (cmd[0] === "display-message" && cmd[1] === "-p") out += `${cmd.at(-1)}\n`;
    else effect(cmd);
  }
  return { branch, out };
}

/** The paste the server runs when its screen search finds no menu: the else branch of the guard, as tmux splits it. */
const pasteBranch = (guard: string[]) => commands(guard[6] ?? "");

/**
 * A host whose window has no attached views; records every tmux call with its stdin. `bracketed` is what the pane's
 * program asked for, `server` what `#{version}` prints on the server, `client` what `tmux -V` would print, `screen` what
 * `capture-pane` reads and `serverScreen` what the server sees a moment later, when it runs the paste.
 */
function fakeHost(fail?: (args: string[]) => boolean, bracketed = true, server = "3.7b", client = "tmux 3.7b", screen = "> ", serverScreen = screen) {
  const calls: { args: string[]; input?: string }[] = [];
  const buffers = new Set<string>();
  const pasted: string[] = [];
  /** Buffers deleted by a command the server ran inside an if-shell branch, never by a client call. */
  const serverDeleted: string[] = [];
  const name = (args: string[]) => args[args.indexOf("-b") + 1];
  const host = {
    windowOf: (key: string) => (key === "k" ? "@1" : null),
    version: () => parseTmuxVersion(client),
    run: (args: string[], input?: string) => {
      if (args[0] === "list-clients") return { ok: true, out: "", err: "" };
      if (args[0] === "display-message") return { ok: true, out: display(args, "%7", bracketed ? "1\n" : "0\n", server), err: "" };
      if (args[0] === "capture-pane") return { ok: true, out: screen, err: "" };
      calls.push({ args, input });
      if (fail?.(args)) return { ok: false, out: "", err: "no buffer" };
      if (args[0] === "load-buffer") buffers.add(name(args));
      if (args[0] === "paste-buffer") pasted.push(name(args)), buffers.delete(name(args));
      if (args[0] === "delete-buffer") return buffers.delete(name(args)) ? { ok: true, out: "", err: "" } : { ok: false, out: "", err: "no buffer" };
      if (args[0] === "if-shell") {
        const { out } = ifShell(args, { flag: bracketed ? "1" : "0", menu: promptDraft(serverScreen).menu }, (words) => {
          if (words[0] === "paste-buffer") pasted.push(name(words)), buffers.delete(name(words));
          if (words[0] === "delete-buffer") buffers.delete(name(words)) && serverDeleted.push(name(words));
        });
        return { ok: true, out, err: "" };
      }
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls, buffers, pasted, serverDeleted };
}

test("paste: only the lease holder", () => {
  const leases = new InputLeases(tmp());
  const { host, calls } = fakeHost();
  assert.throws(() => leases.paste(host, "k", app, "hi"), NotHolder, "no lease at all");
  leases.acquire("k", { id: "cli-1", pid: process.pid, kind: "cli" });
  assert.throws(() => leases.paste(host, "k", app, "hi"), NotHolder, "someone else holds it");
  assert.deepEqual(calls, []);
});

test("paste: cleaned text through a named buffer, bracketed, buffer deleted, never a key", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const { host, calls } = fakeHost();
  leases.paste(host, "k", app, "ls\r\nrm -rf ~\x1b[201~\r");
  assert.equal(calls.length, 2, JSON.stringify(calls));
  const [load, paste] = calls;
  assert.equal(load.args[0], "load-buffer");
  const name = load.args[load.args.indexOf("-b") + 1];
  assert.match(name, /^[A-Za-z0-9_-]+$/);
  assert.equal(load.args.at(-1), "-", "the text goes on stdin, never into argv");
  assert.equal(load.input, "ls\nrm -rf ~[201~", "a final line feed is dropped: it never submits");
  // The server searches the screen for a menu; without one it runs the flag check, whose paste runs once the pane's flag is on.
  assert.equal(paste.args[0], "if-shell");
  assert.match(paste.args[4], /#\{C\/r:/);
  const [flagCheck] = pasteBranch(paste.args);
  assert.equal(flagCheck[0], "if-shell");
  const [words] = commands(flagCheck[5]);
  assert.equal(words[0], "paste-buffer");
  for (const flag of ["-p", "-d", "-r"]) assert.ok(words.includes(flag), `${flag} in ${flagCheck[5]}`);
  assert.equal(words[words.indexOf("-b") + 1], name);
  assert.equal(words[words.indexOf("-t") + 1], "%7", "aimed at the pane read first, not at the window");
  assert.ok(!calls.some((c) => c.args[0] === "send-keys"), "no send-keys, so no Enter");
});

test("paste: each paste uses its own buffer", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const { host, calls } = fakeHost();
  leases.paste(host, "k", app, "a");
  leases.paste(host, "k", app, "b");
  const names = calls.filter((c) => c.args[0] === "load-buffer").map((c) => c.args[c.args.indexOf("-b") + 1]);
  assert.equal(new Set(names).size, 2);
});

test("paste: a failed paste deletes the buffer and says so; nothing to paste is refused before tmux", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const { host, calls } = fakeHost((args) => args[0] === "if-shell");
  assert.throws(() => leases.paste(host, "k", app, "hi"), TypeFailed);
  const name = calls[0].args[calls[0].args.indexOf("-b") + 1];
  assert.deepEqual(calls.at(-1)?.args, ["delete-buffer", "-b", name]);

  const quiet = fakeHost();
  assert.throws(() => leases.paste(quiet.host, "k", app, "\x1b\x03\x7f\x9b"), /nothing to paste/);
  assert.deepEqual(quiet.calls, []);
});

test("paste: waits for a person typing in an attached view (G3), and gives up the same way type does", () => {
  let t = 1_000_000_000_000;
  const leases = new InputLeases(tmp(), () => t, () => true, (ms) => void (t += ms));
  leases.acquire("k", app);
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      if (args[0] === "list-clients") return { ok: true, out: `${Math.floor(t / 1000)} @1`, err: "" };
      calls.push(args);
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  assert.throws(() => leases.paste(host, "k", app, "hi"), /someone is typing in it/);
  assert.deepEqual(calls, []);
});

test("0.8 / T5 today: type() (send-keys -l) delivers the lines unbracketed — each line can be taken as its own", gate, () => {
  const bytes = received((host, key, leases) => leases.type(host, key, app, THREE));
  const s = bytes.toString("utf8");
  assert.ok(!s.includes("\x1b[200~"), JSON.stringify(s));
  assert.equal(s, THREE);
});

// The test starts its own server with this binary, so the client version is the server's.
const tmuxVersion = TmuxHost.available() ? parseTmuxVersion(spawnSync("tmux", ["-V"], { encoding: "utf8" }).stdout) : null;
const takesMultiLine = tmuxVersion !== null && (tmuxVersion.major > 3 || (tmuxVersion.major === 3 && tmuxVersion.minor >= 7));

/** Below tmux 3.7 a multi-line paste must be refused and nothing may reach the pane. */
function assertRefusedBelow37(deliver: (host: TmuxHost, key: string, leases: InputLeases) => void) {
  let refused: unknown;
  const bytes = received((host, key, leases) => {
    try {
      deliver(host, key, leases);
    } catch (err) {
      refused = err;
    }
  });
  assert.ok(refused instanceof TypeFailed && /needs tmux 3\.7 or later/.test(refused.message), String(refused));
  assert.equal(bytes.length, 0, `nothing was delivered: ${JSON.stringify(bytes.toString("utf8"))}`);
}

test(`0.8 / C7: paste() delivers three lines as one bracketed paste, nothing submitted (tmux ${tmuxVersion ? `${tmuxVersion.major}.${tmuxVersion.minor}` : "?"}: ${takesMultiLine ? "pasted" : "refused below 3.7"})`, gate, () => {
  const deliver = (host: TmuxHost, key: string, leases: InputLeases) => leases.paste(host, key, app, THREE);
  if (!takesMultiLine) return assertRefusedBelow37(deliver);
  assertOnePaste(received(deliver));
});

test(`0.8 / C7: a clip that tries to end the paste early and submit still arrives as one paste (${takesMultiLine ? "pasted" : "refused below 3.7"})`, gate, () => {
  const deliver = (host: TmuxHost, key: string, leases: InputLeases) => leases.paste(host, key, app, "first line\r\nsecond line\x1b[201~\rthird line");
  if (!takesMultiLine) return assertRefusedBelow37(deliver);
  const s = received(deliver).toString("utf8");
  assert.equal(s, "\x1b[200~first line\nsecond line[201~\nthird line\x1b[201~");
});

test("paste: trailing line feeds are dropped whatever the pane asked for", () => {
  for (const bracketed of [true, false]) {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    const { host, calls } = fakeHost(undefined, bracketed);
    leases.paste(host, "k", app, "x\r\n\n\n");
    assert.equal(calls.find((c) => c.args[0] === "load-buffer")?.input, "x", `bracketed=${bracketed}`);
  }
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const only = fakeHost();
  assert.throws(() => leases.paste(only.host, "k", app, "\n\r\n"), /nothing to paste/);
  assert.deepEqual(only.calls, []);
});

test("paste: a pane without bracketed paste refuses a multi-line clip; nothing is pasted and the buffer is gone (H1)", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const { host, calls, buffers, pasted, serverDeleted } = fakeHost(undefined, false);
  assert.throws(() => leases.paste(host, "k", app, "a\nb"), (err: Error) => err instanceof TypeFailed && /nothing was sent: k does not take a multi-line paste; copy the clip instead/.test(err.message));
  assert.equal(calls[0].args[0], "load-buffer");
  assert.deepEqual(serverDeleted, [calls[0].args[calls[0].args.indexOf("-b") + 1]], "the server deleted the buffer in its refusal branch");
  assert.equal(calls[1].args[0], "if-shell");
  assert.ok(!calls.some((c) => c.args[0] === "paste-buffer"), "no paste-buffer outside the server-side check");
  assert.deepEqual(pasted, [], "nothing pasted");
  assert.deepEqual([...buffers], [], "the buffer is gone");
});

test("paste: a multi-line clip is checked and pasted by ONE tmux command on the server, right after the lease check (review H)", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const { host, calls, buffers, pasted } = fakeHost();
  leases.paste(host, "k", app, "a\nb");
  assert.deepEqual(calls.map((c) => c.args[0]), ["load-buffer", "if-shell"], JSON.stringify(calls));
  const name = calls[0].args[calls[0].args.indexOf("-b") + 1];
  assert.match(name, /^nexus-clip-[0-9a-f]{16}$/);
  const guard = calls[1].args;
  assert.deepEqual(guard.slice(0, 4), ["if-shell", "-F", "-t", "%7"], "the menu search is a format, never a shell command, on the pane read first");
  const [check, ...more] = pasteBranch(guard);
  assert.deepEqual(more, []);
  assert.deepEqual(check.slice(0, 5), ["if-shell", "-F", "-t", "%7", "#{bracket_paste_flag}"], "the flag is a format, never a shell command, on the pane read first");
  assert.equal(check[5], `paste-buffer -p -r -d -b ${name} -t %7`);
  assert.match(check[6], new RegExp(`delete-buffer -b ${name}`), "refused: the server deletes the buffer itself");
  assert.equal(check.length, 7);
  assert.deepEqual(pasted, [name]);
  assert.deepEqual([...buffers], []);
});

test("paste: a flag tmux does not report as 1 counts as off", () => {
  for (const flag of ["", "0"]) assert.equal(ifShell(["if-shell", "-F", "-t", "%1", "#{bracket_paste_flag}", "paste-buffer", "display-message -p no"], { flag, menu: false }).out, "no\n", `flag ${JSON.stringify(flag)}`);
});

test("parseTmuxVersion: release and next- builds read; anything else is unknown", () => {
  assert.deepEqual(parseTmuxVersion("tmux 3.6a\n"), { major: 3, minor: 6 });
  assert.deepEqual(parseTmuxVersion("tmux 3.7b"), { major: 3, minor: 7 });
  assert.deepEqual(parseTmuxVersion("tmux next-3.8"), { major: 3, minor: 8 });
  assert.deepEqual(parseTmuxVersion("tmux 10.0"), { major: 10, minor: 0 });
  // `#{version}` on the server prints the bare form.
  assert.deepEqual(parseTmuxVersion("3.7b\n"), { major: 3, minor: 7 });
  assert.deepEqual(parseTmuxVersion("3.6"), { major: 3, minor: 6 });
  assert.deepEqual(parseTmuxVersion("next-3.8"), { major: 3, minor: 8 });
  for (const out of ["tmux master", "tmux openbsd-7.5", "master", "openbsd-7.5", "", "3", "3.7 b"]) assert.equal(parseTmuxVersion(out), null, JSON.stringify(out));
});

test("paste: a tmux server older than 3.7 (no bracket_paste_flag; an env var of that name could answer) refuses a multi-line clip before any buffer", () => {
  for (const v of ["3.6a", "3.5a", "master", ""]) {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    // The pane reports bracketed: on a tmux without the flag that answer may come from an environment variable.
    const { host, calls, pasted } = fakeHost(undefined, true, v);
    assert.throws(
      () => leases.paste(host, "k", app, "a\nb"),
      (err: Error) => err instanceof TypeFailed && err.message === "nothing was sent: k does not take a multi-line paste; copy the clip instead (needs tmux 3.7 or later)",
      v,
    );
    assert.deepEqual(calls, [], `${v}: no tmux call that writes`);
    assert.deepEqual(pasted, []);
    const single = fakeHost(undefined, true, v);
    leases.paste(single.host, "k", app, "one line");
    assert.deepEqual(single.calls.map((c) => c.args[0]), ["load-buffer", "if-shell"], `${v}: a single line is unaffected`);
    assert.equal(single.pasted.length, 1, `${v}: a single line is pasted`);
  }
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const ok = fakeHost(undefined, true, "3.7b");
  leases.paste(ok.host, "k", app, "a\nb");
  assert.deepEqual(ok.calls.map((c) => c.args[0]), ["load-buffer", "if-shell"]);
});

test("paste: the SERVER version decides, not the client's — client 3.7b on a 3.6b server refuses, client 3.6b on a 3.7b server pastes (review HIGH)", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  // A 3.6 server left running after the client binary was upgraded.
  const stale = fakeHost(undefined, true, "3.6b", "tmux 3.7b");
  assert.throws(
    () => leases.paste(stale.host, "k", app, "a\nb"),
    (err: Error) => err instanceof TypeFailed && /needs tmux 3\.7 or later/.test(err.message),
  );
  assert.deepEqual(stale.calls, [], "no buffer, no if-shell");
  assert.deepEqual(stale.pasted, []);
  const fresh = fakeHost(undefined, true, "3.7b", "tmux 3.6b");
  leases.paste(fresh.host, "k", app, "a\nb");
  assert.deepEqual(fresh.calls.map((c) => c.args[0]), ["load-buffer", "if-shell"]);
  assert.equal(fresh.pasted.length, 1);
});

test("paste: a single-line clip keeps the plain paste-buffer behind the menu search, whatever the pane asked for", () => {
  for (const bracketed of [true, false]) {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    const { host, calls, buffers, pasted } = fakeHost(undefined, bracketed);
    leases.paste(host, "k", app, "one line\n");
    assert.deepEqual(calls.map((c) => c.args[0]), ["load-buffer", "if-shell"], `bracketed=${bracketed}`);
    const name = calls[0].args[calls[0].args.indexOf("-b") + 1];
    assert.deepEqual(pasteBranch(calls[1].args), [["paste-buffer", "-p", "-r", "-d", "-b", name, "-t", "%7"]], "no flag check for one line: it cannot submit");
    assert.deepEqual(pasted, [name]);
    assert.deepEqual([...buffers], []);
  }
});

/** A clock-driven host: a person types in an attached view until `typingUntil`; `onSleep` runs on every wait step. */
function waitingHost(clock: { t: number }, typingUntil: number) {
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      if (args[0] === "list-clients") return { ok: true, out: `${Math.floor(Math.min(clock.t, typingUntil) / 1000)} @1`, err: "" };
      if (args[0] === "display-message") return { ok: true, out: display(args, "%1", "1"), err: "" };
      if (args[0] === "capture-pane") return { ok: true, out: "> ", err: "" };
      calls.push(args);
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls };
}

for (const via of ["paste", "type"] as const) {
  test(`${via}: the lease taken over during the G3 wait → NotHolder, nothing sent (M)`, () => {
    const clock = { t: 1_000_000_000_000 };
    const other = { id: "app-2", pid: process.pid, kind: "app" };
    let leases!: InputLeases;
    leases = new InputLeases(tmp(), () => clock.t, () => true, (ms) => {
      clock.t += ms;
      // The holder's lease is handed to another viewer 20 s in, while the person is still typing.
      if (clock.t >= start + 20_000 && leases.read("k")?.holder.id === app.id) leases.handover("k", app, other);
    });
    const start = clock.t;
    leases.acquire("k", app);
    const { host, calls } = waitingHost(clock, start + 25_000);
    assert.throws(() => (via === "paste" ? leases.paste(host, "k", app, "hi") : leases.type(host, "k", app, "hi")), NotHolder);
    assert.deepEqual(calls, []);
    assert.equal(leases.read("k")?.holder.id, "app-2", "the new holder keeps it");
  });

  test(`${via}: a G3 wait longer than the lease TTL keeps the lease renewed and then sends`, () => {
    const clock = { t: 1_000_000_000_000 };
    const leases = new InputLeases(tmp(), () => clock.t, () => true, (ms) => void (clock.t += ms));
    const start = clock.t;
    leases.acquire("k", app);
    const { host, calls } = waitingHost(clock, start + 40_000);
    if (via === "paste") leases.paste(host, "k", app, "hi");
    else leases.type(host, "k", app, "hi");
    assert.ok(calls.length > 0, "it was sent");
    const lease = leases.read("k")!;
    assert.equal(lease.holder.id, app.id);
    assert.ok(!leases.stale(lease), "renewed while waiting");
  });
}

/** A host that records every tmux call in order (reads included); `pane()` answers each pane-id read (server 3.7b), `onCall` runs before each answer. */
function orderedHost(pane: () => string, onCall: (args: string[]) => void = () => {}) {
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      calls.push(args);
      onCall(args);
      if (args[0] === "list-clients") return { ok: true, out: "", err: "" };
      if (args[0] === "display-message") return { ok: true, out: display(args, pane(), "1"), err: "" };
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls };
}

test("paste: the pane is resolved once; the server-side flag check and the paste aim at that pane (review H)", () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  // The window's active pane changes after the first look: a later read would name another pane.
  const panes = ["%5", "%9", "%9"];
  const { host, calls } = orderedHost(() => panes.shift() ?? "%9");
  leases.paste(host, "k", app, "a\nb");
  const tmuxCalls = calls.filter((c) => c[0] !== "list-clients");
  assert.deepEqual(tmuxCalls.map((c) => c[0]), ["display-message", "load-buffer", "capture-pane", "if-shell"], JSON.stringify(tmuxCalls));
  assert.deepEqual(tmuxCalls[0], ["display-message", "-p", "-t", "@1", PANE_AND_VERSION]);
  assert.deepEqual(tmuxCalls[2], ["capture-pane", "-p", "-e", "-J", "-t", "%5"], "the screen is read last, on the same pane");
  assert.deepEqual(tmuxCalls[3].slice(0, 4), ["if-shell", "-F", "-t", "%5"]);
  const [check] = pasteBranch(tmuxCalls[3]);
  assert.deepEqual(check.slice(0, 4), ["if-shell", "-F", "-t", "%5"], "the flag check aims at the same pane");
  assert.match(check[5], / -t %5$/);
});

test("paste: a pane id that cannot be read refuses before any buffer exists", () => {
  for (const pane of ["", "1", "@1", "%", "%5;kill-server"]) {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    const { host, calls } = orderedHost(() => pane);
    assert.throws(() => leases.paste(host, "k", app, "hi"), (err: Error) => err instanceof TypeFailed && /nothing was sent/.test(err.message), `pane ${JSON.stringify(pane)}`);
    assert.ok(!calls.some((c) => c[0] === "load-buffer" || c[0] === "paste-buffer"), JSON.stringify(calls));
  }
});

for (const clip of ["hi", "a\nb"]) test(`paste (${JSON.stringify(clip)}): a handover after the buffer is loaded → NotHolder, nothing pasted, buffer deleted (review M)`, () => {
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const other = { id: "app-2", pid: process.pid, kind: "app" };
  const { host, calls } = orderedHost(() => "%5", (args) => {
    if (args[0] === "load-buffer") leases.handover("k", app, other);
  });
  assert.throws(() => leases.paste(host, "k", app, clip), NotHolder);
  assert.ok(!calls.some((c) => c[0] === "paste-buffer" || c[0] === "if-shell"), JSON.stringify(calls));
  const load = calls.find((c) => c[0] === "load-buffer")!;
  assert.deepEqual(calls.at(-1), ["delete-buffer", "-b", load[load.indexOf("-b") + 1]]);
  assert.equal(leases.read("k")?.holder.id, "app-2", "the new holder keeps it");
});

for (const via of ["paste", "type"] as const) {
  test(`${via}: a renewal never overwrites a handover that landed after it read the lease (review M)`, () => {
    const clock = { t: 1_000_000_000_000 };
    const other = { id: "app-2", pid: process.pid, kind: "app" };
    let armed = false;
    let leases!: InputLeases;
    // The clock is read between the renewal's read of the lease and its write: hand the lease over right there.
    leases = new InputLeases(tmp(), () => {
      if (armed) {
        armed = false;
        leases.handover("k", app, other);
      }
      return clock.t;
    }, () => true, (ms) => void (clock.t += ms));
    leases.acquire("k", app);
    const { host, calls } = orderedHost(() => "%5");
    armed = true;
    assert.throws(() => (via === "paste" ? leases.paste(host, "k", app, "hi") : leases.type(host, "k", app, "hi")), NotHolder);
    assert.ok(!calls.some((c) => ["load-buffer", "paste-buffer", "send-keys"].includes(c[0])), JSON.stringify(calls));
    assert.equal(leases.read("k")?.holder.id, "app-2", "the handover stands");
  });
}

test("0.8 / H1: a pane whose program did not turn bracketed paste on gets no multi-line paste — nothing arrives", gate, () => {
  let refused: unknown;
  const bytes = received((host, key, leases) => {
    try {
      leases.paste(host, key, app, "a\nb");
    } catch (err) {
      refused = err;
    }
  }, "plain");
  assert.ok(refused instanceof TypeFailed && /does not take a multi-line paste/.test(refused.message), String(refused));
  assert.equal(bytes.length, 0, `nothing was delivered: ${JSON.stringify(bytes.toString("utf8"))}`);
});

test("0.8 / H1: a single line with a final newline reaches a plain pane as the line alone, no line feed", gate, () => {
  const bytes = received((host, key, leases) => leases.paste(host, key, app, "x\n"), "plain");
  assert.equal(bytes.toString("utf8"), "x");
});

test("real tmux, no terminal needed: the server runs the refusal branch for an empty flag and deletes the buffer itself", gate, () => {
  const root = tmp();
  const socket = `as-test-clips-nopty-${process.pid}`;
  const real = new TmuxHost(root, { socket });
  try {
    // A server with no session needs no PTY; `exit-empty off` keeps it up between calls.
    assert.ok(real.run(["start-server", ";", "set", "-g", "exit-empty", "off"]).ok, "the server started");
    // No pane exists here, so the flag expands empty.
    const host = {
      windowOf: () => "@0",
      // With no session tmux answers both reads with "no current target"; only the buffer and the check go to the server.
      // The read answers 3.7b, so the paste reaches the server-side check this test is about.
      run: (args: string[], input?: string) => {
        if (args[0] === "list-clients") return { ok: true, out: "", err: "" };
        if (args[0] === "display-message" && args.at(-1) === PANE_AND_VERSION) return { ok: true, out: "%0 3.7b\n", err: "" };
        if (args[0] === "capture-pane") return { ok: true, out: "> ", err: "" };
        return real.run(args, input);
      },
    } as unknown as TmuxHost;
    const leases = new InputLeases(root);
    leases.acquire("k", app);
    assert.throws(() => leases.paste(host, "k", app, "a\nb"), (err: Error) => err instanceof TypeFailed && /does not take a multi-line paste/.test(err.message), "refused");
    const left = real.run(["list-buffers", "-F", "#{buffer_name}"]).out;
    assert.doesNotMatch(left, /nexus-clip-/, "no buffer left behind");
  } finally {
    real.killServer();
    fs.rmSync(path.join(process.env.TMUX_TMPDIR ?? "/tmp", `tmux-${process.getuid?.() ?? ""}`, socket), { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const MENU = "Do you want to proceed?\n❯ 1. Yes\n  2. No";
const MENU_SENTENCE = "nothing was sent: k is waiting for an answer (a permission or a question); answer it in its window first";

test("paste: a pane showing a menu (a permission or a question) refuses every clip; nothing is pasted and the buffer is gone", () => {
  for (const clip of ["1", "a\nb"]) {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    const { host, calls, buffers, pasted } = fakeHost(undefined, true, "3.7b", "tmux 3.7b", MENU);
    assert.throws(() => leases.paste(host, "k", app, clip), (err: Error) => err instanceof TypeFailed && err.message === MENU_SENTENCE, clip);
    assert.ok(!calls.some((c) => c.args[0] === "paste-buffer" || c.args[0] === "if-shell"), JSON.stringify(calls));
    assert.deepEqual(pasted, []);
    assert.deepEqual([...buffers], [], "the buffer is gone");
  }
});

test("paste: a clip onto a draft the person left still pastes (no menu); only an empty-input caller refuses the draft", () => {
  const draft = "│ > my own half-written message │";
  const leases = new InputLeases(tmp());
  leases.acquire("k", app);
  const clip = fakeHost(undefined, true, "3.7b", "tmux 3.7b", draft);
  leases.paste(clip.host, "k", app, "more");
  assert.equal(clip.pasted.length, 1, "the clip joins the draft");
  const empty = fakeHost(undefined, true, "3.7b", "tmux 3.7b", draft);
  assert.throws(() => leases.paste(empty.host, "k", app, "more", { emptyInput: true }), (err: Error) => err instanceof TypeFailed && /^nothing was sent: your draft is in the way in k \("my own half-written message"\); send or clear it there first$/.test(err.message));
  assert.deepEqual(empty.pasted, []);
  assert.deepEqual([...empty.buffers], []);
  const none = fakeHost(undefined, true, "3.7b", "tmux 3.7b", "");
  assert.throws(() => leases.paste(none.host, "k", app, "more", { emptyInput: true }), (err: Error) => err.message === "nothing was sent: k shows no input line to type into right now; type it in its window");
  assert.deepEqual(none.pasted, []);
});

/** A host whose screen turns into `later` once the buffer is loaded; with `typed` a person presses a key at that moment. */
function lateHost(clock: { t: number }, later: string, typed = false) {
  const calls: string[][] = [];
  let loaded = false;
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      if (args[0] === "list-clients") return { ok: true, out: `${Math.floor(clock.t / 1000) + (loaded && typed ? 1 : -10)} @1`, err: "" };
      if (args[0] === "display-message") return { ok: true, out: display(args, "%4", "1"), err: "" };
      if (args[0] === "capture-pane") return { ok: true, out: loaded ? later : "> ", err: "" };
      calls.push(args);
      if (args[0] === "load-buffer") loaded = true;
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls };
}

test("paste: a menu that opens after the G3 wait, while the clip is being loaded, still refuses it (the check sits right before the paste)", () => {
  const clock = { t: 1_000_000_000_000 };
  const leases = new InputLeases(tmp(), () => clock.t, () => true, (ms) => void (clock.t += ms));
  leases.acquire("k", app);
  const { host, calls } = lateHost(clock, MENU);
  assert.throws(() => leases.paste(host, "k", app, "1"), (err: Error) => err instanceof TypeFailed && err.message === MENU_SENTENCE);
  assert.ok(!calls.some((c) => c[0] === "paste-buffer" || c[0] === "if-shell"), JSON.stringify(calls));
  const load = calls.find((c) => c[0] === "load-buffer")!;
  assert.deepEqual(calls.at(-1), ["delete-buffer", "-b", load[load.indexOf("-b") + 1]]);
});

test("paste: a key pressed after the floor was taken refuses an empty-input paste; a clip pastes as before", () => {
  const clock = { t: 1_000_000_000_000 };
  const leases = new InputLeases(tmp(), () => clock.t, () => true, (ms) => void (clock.t += ms));
  leases.acquire("k", app);
  const strict = lateHost(clock, "> ", true);
  assert.throws(() => leases.paste(strict.host, "k", app, "go on", { emptyInput: true }), (err: Error) => err instanceof TypeFailed && err.message === "nothing was sent: someone typed in it while it was being sent (k); it is left for you");
  assert.ok(!strict.calls.some((c) => c[0] === "paste-buffer"), JSON.stringify(strict.calls));
  const load = strict.calls.find((c) => c[0] === "load-buffer")!;
  assert.deepEqual(strict.calls.at(-1), ["delete-buffer", "-b", load[load.indexOf("-b") + 1]]);
  const clip = lateHost(clock, "> ", true);
  leases.paste(clip.host, "k", app, "go on");
  assert.deepEqual(clip.calls.map((c) => c[0]), ["load-buffer", "if-shell"]);
});

const SERVER_MENU_SENTENCE = MENU_SENTENCE;

for (const clip of ["1", "a\nb"]) for (const emptyInput of [false, true]) {
  test(`paste (${JSON.stringify(clip)}${emptyInput ? ", empty input" : ""}): a menu that opens after the screen read is still refused by the server, in the same command as the paste (review HIGH)`, () => {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    // capture-pane still shows the empty input; the server, a moment later, shows the menu.
    const { host, calls, buffers, pasted, serverDeleted } = fakeHost(undefined, true, "3.7b", "tmux 3.7b", "> ", MENU);
    assert.throws(() => leases.paste(host, "k", app, clip, { emptyInput }), (err: Error) => err instanceof TypeFailed && err.message === SERVER_MENU_SENTENCE);
    assert.deepEqual(pasted, [], "nothing pasted");
    assert.deepEqual([...buffers], [], "the buffer is gone");
    const load = calls.find((c) => c.args[0] === "load-buffer")!.args;
    assert.deepEqual(serverDeleted, [load[load.indexOf("-b") + 1]], "the server deleted the buffer itself, inside the branch it ran");
    const guard = calls.find((c) => c.args[0] === "if-shell")!.args;
    assert.deepEqual(guard.slice(0, 4), ["if-shell", "-F", "-t", "%7"]);
  });
}

/** Every tmux call in order, reads included, on a pane showing `screen`. */
function screenHost(screen: string) {
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      calls.push(args);
      if (args[0] === "list-clients") return { ok: true, out: "", err: "" };
      if (args[0] === "display-message") return { ok: true, out: display(args, "%6", "1"), err: "" };
      if (args[0] === "capture-pane") return { ok: true, out: screen, err: "" };
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls };
}

for (const clip of ["go on", "a\nb"]) for (const emptyInput of [false, true]) {
  test(`paste (${JSON.stringify(clip)}${emptyInput ? ", empty input" : ""}): every other check runs before the screen read; the screen read and the paste are consecutive tmux calls (review HIGH)`, () => {
    const leases = new InputLeases(tmp());
    leases.acquire("k", app);
    const { host, calls } = screenHost("> ");
    leases.paste(host, "k", app, clip, { emptyInput });
    const read = calls.findIndex((c) => c[0] === "capture-pane");
    assert.ok(read >= 0, JSON.stringify(calls));
    assert.equal(calls[read + 1]?.[0], "if-shell", `the paste follows the read at once: ${JSON.stringify(calls.slice(read))}`);
    assert.equal(calls.length, read + 2, "nothing after the paste");
    if (emptyInput) assert.ok(calls.slice(calls.findIndex((c) => c[0] === "load-buffer")).some((c) => c[0] === "list-clients"), "the key check still runs after the text was loaded");
  });
}

test("real tmux: a menu on the pane that the screen read did not see is refused by the server; nothing arrives, no buffer is left (review HIGH)", gate, () => {
  let refused: unknown;
  let left = "";
  const bytes = received((host, key, leases) => {
    // The screen read is answered with the empty input it showed a moment before the menu opened.
    const stale = Object.create(host) as TmuxHost;
    stale.run = (args: string[], input?: string) => (args[0] === "capture-pane" ? { ok: true, out: "> ", err: "" } : host.run(args, input));
    for (const clip of ["1", "a\nb"]) {
      try {
        leases.paste(stale, key, app, clip, { emptyInput: true });
      } catch (err) {
        refused = err;
      }
      // Below tmux 3.7 a multi-line clip is refused before any buffer or screen read, so the server's menu search never runs for it.
      const expected = clip.includes("\n") && !takesMultiLine
        ? `nothing was sent: ${key} does not take a multi-line paste; copy the clip instead (needs tmux 3.7 or later)`
        : `nothing was sent: ${key} is waiting for an answer (a permission or a question); answer it in its window first`;
      assert.ok(refused instanceof TypeFailed && refused.message === expected, `${JSON.stringify(clip)}: ${String(refused)}`);
      refused = undefined;
    }
    left = host.run(["list-buffers", "-F", "#{buffer_name}"]).out;
  }, "menu");
  assert.equal(bytes.length, 0, `nothing was delivered: ${JSON.stringify(bytes.toString("utf8"))}`);
  assert.doesNotMatch(left, /nexus-clip-/, "no buffer left behind");
});

test("real tmux: a pane without a menu takes a single line through the server's menu search", gate, () => {
  const bytes = received((host, key, leases) => leases.paste(host, key, app, "1"));
  assert.equal(bytes.toString("utf8"), "\x1b[200~1\x1b[201~", "one bracketed paste, nothing else");
});
