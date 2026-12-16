/**
 * One writer per hosted session (road-to-agent-switch-v3-central, Phase 1).
 *
 * Whoever holds a session's input lease may type into it; every other viewer
 * gets a read-only mirror (`TmuxHost.capture`). The lease is a small file per
 * session, created with O_EXCL so two writers can never both win. It moves only
 * by an explicit handover from the holder, or — when the holder is gone (its
 * process died, or it stopped renewing) — by recovery.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { pasteText } from "../clips/terminal-text.js";
import { promptDraft } from "./prompt.js";
import { parseTmuxVersion, type TmuxHost } from "./tmux-host.js";

/** Typing into a hosted window did not happen; the message says why. */
/** `code` tells a caller that must not guess from the sentence why nothing was typed (a remote draft answers it). */
export class TypeFailed extends Error {
  constructor(message: string, readonly code: "not-empty" | "menu" | "typing" | "no-multiline" | "failed" = "failed") {
    super(message);
  }
}

/** A person who typed in an attached view this recently is still typing (G3). */
export const DRAFT_QUIET_MS = 3_000;
/** How long an automated send waits for that person before it gives up. */
export const DRAFT_WAIT_MS = 60_000;

/** What the server prints when it refused a multi-line paste; the paste branch prints nothing. */
const REFUSED = "nexus-clip-refused";
/** What the server prints when its own screen search found a menu; the paste branch prints nothing. */
const MENU_OPEN = "nexus-clip-menu";
/** What the server prints from `pressInterrupt`'s commands: which branch it took. */
const INTERRUPT_MENU = "nexus-interrupt-menu";
const INTERRUPT_PRESSED = "nexus-interrupt-pressed";
const INTERRUPT_NO_HINT = "nexus-interrupt-no-hint";

/**
 * The menu `promptDraft` sees, as a search the tmux SERVER runs over the pane's visible lines (`#{C/r:…}`,
 * POSIX extended regex, tmux 3.0 and later): a line with the prompt mark before a numbered option
 * (`❯ 1. Yes`) and a line holding a numbered option of its own (`  2. No`). Unlike `promptDraft` it cannot
 * ask for the two to be near each other, so a draft that starts with `1. ` under a numbered list counts
 * as a menu: a refusal too many, never a paste too many. No `,` `}` `#` or `'`: the format and the
 * command string would split there.
 */
const SELECTED_OPTION = "^([[:space:]]|│|┃|\\|)*(>|›|❯)[[:space:]]+[0-9]+\\.[[:space:]]";
const OTHER_OPTION = "^([[:space:]]|│|┃|\\|)*[0-9]+\\.[[:space:]]";
/** True (a line number) while the pane shows a menu; 0 otherwise. A server without the search reads it as no menu. */
const MENU_ON_SCREEN = `#{?#{C/r:${SELECTED_OPTION}},#{C/r:${OTHER_OPTION}},0}`;
const MENU_SENTENCE = (key: string) => `nothing was sent: ${key} is waiting for an answer (a permission or a question); answer it in its window first`;

/**
 * Whether the tmux SERVER has `#{bracket_paste_flag}` (3.7 and later). An older server does
 * not expand it empty: it falls back to an environment variable of that name, which could
 * read as on while the program has bracketed paste off. The client binary's `tmux -V` does
 * not count: a 3.6 server left running after an upgrade to 3.7 still answers as 3.6.
 */
function bracketFlagKnown(serverVersion: string): boolean {
  const v = parseTmuxVersion(serverVersion);
  return v !== null && (v.major > 3 || (v.major === 3 && v.minor >= 7));
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** A holder that has not renewed for this long has lost the lease. */
export const LEASE_TTL_MS = 15_000;

export interface Holder {
  /** A stable id per viewer (an app window, a CLI run). */
  id: string;
  pid: number;
  /** For the UI: "app", "cli", "tray", "remote". */
  kind: string;
}

export interface Lease {
  key: string;
  holder: Holder;
  acquiredAt: string;
  renewedAt: string;
}

export class LeaseHeld extends Error {
  constructor(readonly lease: Lease) {
    super(`${lease.key} is being typed into by ${lease.holder.kind} ${lease.holder.id}`);
  }
}

export class NotHolder extends Error {}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class InputLeases {
  private readonly dir: string;

  constructor(root: string, private readonly now: () => number = Date.now, private readonly isAlive: (pid: number) => boolean = alive, private readonly sleep: (ms: number) => void = sleepSync) {
    this.dir = path.join(root, "host", "leases");
  }

  private file(key: string): string {
    return path.join(this.dir, crypto.createHash("sha256").update(key).digest("hex").slice(0, 32) + ".json");
  }

  read(key: string): Lease | null {
    return this.readRaw(key)?.lease ?? null;
  }

  private readRaw(key: string): { raw: string; lease: Lease } | null {
    try {
      const raw = fs.readFileSync(this.file(key), "utf8");
      return { raw, lease: JSON.parse(raw) };
    } catch {
      return null;
    }
  }

  /** Is this lease no longer backed by a live, renewing holder? */
  stale(l: Lease): boolean {
    return !this.isAlive(l.holder.pid) || this.now() - Date.parse(l.renewedAt) > LEASE_TTL_MS;
  }

  private write(lease: Lease, exclusive: boolean): boolean {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const body = JSON.stringify(lease) + "\n";
    const tmp = `${this.file(lease.key)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    if (exclusive) {
      // Linked in whole, never created empty and then written: a racing reader of a half-written
      // file saw no lease, found the name taken, and gave up with an error instead of LeaseHeld.
      try {
        fs.linkSync(tmp, this.file(lease.key));
        return true;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw err;
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
    fs.renameSync(tmp, this.file(lease.key));
    return true;
  }

  /** Take the lease, or renew it if `holder` has it already. Throws LeaseHeld while someone else holds it. */
  acquire(key: string, holder: Holder): Lease {
    const at = new Date(this.now()).toISOString();
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = this.read(key);
      if (!cur) {
        const fresh: Lease = { key, holder, acquiredAt: at, renewedAt: at };
        if (this.write(fresh, true)) return fresh;
        continue; // another writer was faster: look again
      }
      if (cur.holder.id === holder.id) {
        const renewed = { ...cur, holder, renewedAt: at };
        this.write(renewed, false);
        return renewed;
      }
      if (!this.stale(cur)) throw new LeaseHeld(cur);
      // Recovery: remove the dead holder's lease, then race for a fresh one.
      try {
        if (this.read(key)?.renewedAt === cur.renewedAt) fs.unlinkSync(this.file(key));
      } catch {
        // gone already
      }
    }
    const cur = this.read(key);
    if (cur) throw new LeaseHeld(cur);
    throw new Error(`could not take the lease for ${key}`);
  }

  /** Explicit handover: only the holder can give the lease to someone else. */
  handover(key: string, from: Holder, to: Holder): Lease {
    const cur = this.read(key);
    if (!cur || cur.holder.id !== from.id) throw new NotHolder(`${from.id} does not hold ${key}`);
    const at = new Date(this.now()).toISOString();
    const next: Lease = { key, holder: to, acquiredAt: at, renewedAt: at };
    this.write(next, false);
    return next;
  }

  release(key: string, holder: Holder): boolean {
    const cur = this.read(key);
    if (!cur || cur.holder.id !== holder.id) return false;
    try {
      fs.unlinkSync(this.file(key));
    } catch {
      return false;
    }
    return true;
  }

  /**
   * Renews the lease if `holder` still has it and it is not stale; otherwise NotHolder.
   * The renewal replaces the file only while it still holds what was read, so a handover
   * that landed in between is not overwritten. The compare and the rename are two steps:
   * a handover renamed into place exactly between them is still lost (no compare-and-swap
   * rename exists); the re-read after the rename catches one that lands after it.
   */
  private stillHolder(key: string, holder: Holder): void {
    const notHolder = () => new NotHolder(`${holder.id} does not hold the input lease for ${key}`);
    const cur = this.readRaw(key);
    if (!cur || cur.lease.holder.id !== holder.id || this.stale(cur.lease)) throw notHolder();
    const body = JSON.stringify({ ...cur.lease, renewedAt: new Date(this.now()).toISOString() }) + "\n";
    const file = this.file(key);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    if (this.readRaw(key)?.raw !== cur.raw) {
      fs.rmSync(tmp, { force: true });
      throw notHolder();
    }
    fs.renameSync(tmp, file);
    if (this.read(key)?.holder.id !== holder.id) throw notHolder();
  }

  /**
   * The checks every write into a hosted window shares: the caller holds the lease, the
   * window exists, and (G3) a person typing in a view attached to it (a terminal start,
   * `host attach`) has had the floor and has been quiet for a moment. Gives up rather than
   * mix keys. `lastKey` lets the caller look again later; `seen` is when it looked last.
   */
  private takeFloor(host: TmuxHost, key: string, holder: Holder) {
    this.stillHolder(key, holder);
    const window = host.windowOf(key);
    if (!window) throw new Error(`no hosted session ${key}`);
    const tmux = (args: string[], input?: string) => {
      const r = host.run(args, input);
      if (!r.ok) throw new TypeFailed(`typing into ${key} failed: ${r.err.trim() || "tmux refused"}`);
      return r.out;
    };
    const lastKey = () => {
      const times = tmux(["list-clients", "-F", "#{client_activity} #{window_id}"])
        .split("\n")
        .map((l) => l.trim().split(" "))
        .filter(([, w]) => w === window)
        .map(([a]) => Number(a) * 1000)
        .filter((n) => Number.isFinite(n));
      return times.length ? Math.max(...times) : -Infinity;
    };
    const giveUp = this.now() + DRAFT_WAIT_MS;
    let seen = lastKey();
    while (this.now() - seen < DRAFT_QUIET_MS) {
      if (this.now() >= giveUp) throw new TypeFailed(`nothing was sent: someone is typing in it (${key}); it is left for you`, "typing");
      this.sleep(250);
      // The wait can outlast LEASE_TTL_MS: renew while waiting, and stop at once if the lease moved.
      this.stillHolder(key, holder);
      seen = lastKey();
    }
    return { window, tmux, lastKey, seen };
  }

  /**
   * Type `text` into a hosted session — only as the lease holder, only literally.
   * With Enter, only into an empty input line: Enter submits whatever is there,
   * so a draft the user left is never sent along. Every tmux call that fails is
   * reported (TypeFailed), and nothing follows it. `check` throws to stop: it runs after the
   * wait for quiet (nothing typed yet) and again right before Enter, where what was typed
   * here is taken back first (G2: a prompt that opened meanwhile would take Enter as a choice).
   */
  type(host: TmuxHost, key: string, holder: Holder, text: string, opts: { enter?: boolean; check?: () => void } = {}): void {
    const { window, tmux, lastKey, seen } = this.takeFloor(host, key, holder);
    opts.check?.();
    if (opts.enter) {
      // -e keeps the styling, which tells a dimmed placeholder from typed text.
      const input = promptDraft(tmux(["capture-pane", "-p", "-e", "-J", "-t", window]));
      if (input.menu) throw new TypeFailed(MENU_SENTENCE(key));
      if (!input.found) throw new TypeFailed(`nothing was sent: ${key} shows no input line to type into right now; type it in its window`);
      if (input.draft) throw new TypeFailed(`nothing was sent: your draft is in the way in ${key} ("${input.draft.length > 40 ? `${input.draft.slice(0, 39)}…` : input.draft}"); send or clear it there first`);
    }
    // -l: the text is typed as-is, never read as tmux key names. tmux still reads an argument ending in `;` as a
    // command separator and drops that `;` (an inner one stays): each trailing `;` goes alone as `\;`, which tmux types.
    const body = text.replace(/;+$/, "");
    if (body) tmux(["send-keys", "-t", window, "-l", body]);
    for (let i = body.length; i < text.length; i++) tmux(["send-keys", "-t", window, "-l", "\\;"]);
    if (opts.enter) {
      // A key between the text and Enter would be submitted with it: take back only what was typed here.
      const takeBack = () => {
        if (text) tmux(["send-keys", "-t", window, "-N", String([...text].length), "BSpace"]);
      };
      if (lastKey() > seen) {
        takeBack();
        throw new TypeFailed(`nothing was sent: someone typed in it while it was being sent (${key}); it is left for you`);
      }
      try {
        opts.check?.();
      } catch (err) {
        takeBack();
        throw err;
      }
      tmux(["send-keys", "-t", window, "Enter"]);
    }
  }

  /**
   * Press the interrupt key in a hosted session (`host interrupt`): only as the lease holder, and
   * only while the program shows `hint` (its own "esc to interrupt") and no menu. Both are searched
   * by the tmux SERVER in the same command as the key, so a turn that ended or a prompt that opened
   * after any earlier read is still seen: Esc at a menu would answer it (council 2026-12-15).
   * No wait for quiet as `type` has: the key types no text, and a stop that waits a minute is none.
   * `hint` is a POSIX extended regex without `,` `}` `#` or `'`.
   */
  pressInterrupt(host: TmuxHost, key: string, holder: Holder, keyName: string, hint: string): "pressed" | "menu" | "no-hint" {
    this.stillHolder(key, holder);
    const window = host.windowOf(key);
    if (!window) throw new Error(`no hosted session ${key}`);
    const tmux = (args: string[]) => {
      const r = host.run(args);
      if (!r.ok) throw new TypeFailed(`pressing ${keyName} in ${key} failed: ${r.err.trim() || "tmux refused"}`);
      return r.out;
    };
    const pane = tmux(["display-message", "-p", "-t", window, "#{pane_id}"]).trim();
    if (!/^%\d+$/.test(pane)) throw new TypeFailed(`nothing was pressed: the pane of ${key} could not be found`);
    if (!/^[A-Za-z0-9-]+$/.test(keyName)) throw new Error(`not a tmux key name: ${keyName}`);
    // One condition, evaluated once, guards the key: no menu AND the hint. Nothing the program draws
    // can land between the check and the key. Why nothing was pressed is asked afterwards: only
    // the message depends on that second read.
    const pressed = tmux([
      "if-shell", "-F", "-t", pane, `#{?${MENU_ON_SCREEN},0,#{C/r:${hint}}}`,
      `send-keys -t ${pane} ${keyName} ; display-message -p ${INTERRUPT_PRESSED}`,
      `display-message -p ${INTERRUPT_NO_HINT}`,
    ]);
    if (pressed.split("\n").map((l) => l.trim()).includes(INTERRUPT_PRESSED)) return "pressed";
    const why = tmux(["if-shell", "-F", "-t", pane, MENU_ON_SCREEN, `display-message -p ${INTERRUPT_MENU}`, `display-message -p ${INTERRUPT_NO_HINT}`]);
    return why.split("\n").map((l) => l.trim()).includes(INTERRUPT_MENU) ? "menu" : "no-hint";
  }

  /**
   * Put a clip into a hosted session's input line (clips contract C7): only as the lease
   * holder, after the same G3 wait as `type`, with control characters and final line feeds
   * stripped, as one bracketed paste. Enter is never sent: the person submits.
   * An open menu refuses it: pasted characters there can be taken as a choice. It is looked for
   * twice: in the screen read, and by the server in the same command as the paste. With
   * `emptyInput`, a missing input line, a draft, and a key pressed after the floor was taken refuse it too.
   */
  paste(host: TmuxHost, key: string, holder: Holder, text: string, opts: { emptyInput?: boolean } = {}): void {
    const clean = pasteText(text);
    if (!clean) throw new TypeFailed(`nothing to paste into ${key}`);
    const { window, tmux, lastKey, seen } = this.takeFloor(host, key, holder);
    // A window's active pane can change between calls: every later call aims at this one pane.
    const [pane = "", serverVersion = ""] = tmux(["display-message", "-p", "-t", window, "#{pane_id} #{version}"]).trim().split(/\s+/);
    if (!/^%\d+$/.test(pane)) throw new TypeFailed(`nothing was sent: the pane of ${key} could not be found; copy the clip instead`);
    if (clean.includes("\n") && !bracketFlagKnown(serverVersion)) {
      throw new TypeFailed(`nothing was sent: ${key} does not take a multi-line paste; copy the clip instead (needs tmux 3.7 or later)`, "no-multiline");
    }
    const buffer = `nexus-clip-${crypto.randomBytes(8).toString("hex")}`;
    // On stdin, never in argv: tmux would read `;` and key names in an argument.
    tmux(["load-buffer", "-b", buffer, "-"], clean);
    try {
      // Every check that is not the screen read runs before it, so the read and the paste are consecutive tmux calls.
      this.stillHolder(key, holder);
      if (opts.emptyInput && lastKey() > seen) throw new TypeFailed(`nothing was sent: someone typed in it while it was being sent (${key}); it is left for you`, "typing");
      // Read last, after the G3 wait and the load: a menu can open during either.
      const input = promptDraft(tmux(["capture-pane", "-p", "-e", "-J", "-t", pane]));
      if (input.menu) throw new TypeFailed(MENU_SENTENCE(key), "menu");
      if (opts.emptyInput) {
        if (!input.found) throw new TypeFailed(`nothing was sent: ${key} shows no input line to type into right now; type it in its window`, "not-empty");
        if (input.draft) throw new TypeFailed(`nothing was sent: your draft is in the way in ${key} ("${input.draft.length > 40 ? `${input.draft.slice(0, 39)}…` : input.draft}"); send or clear it there first`, "not-empty");
      }
      // -p bracketed (one paste, however many lines), -r keeps \n (tmux would turn it into \r), -d deletes the buffer.
      const paste = `paste-buffer -p -r -d -b ${buffer} -t ${pane}`;
      // One line with its final line feeds stripped cannot submit, bracketed or not. Several lines need the program's
      // bracketed paste, or each line feed is a submitted line; -F reads the flag as a format (no shell), empty or 0 is off.
      const pasteChecked = clean.includes("\n") ? `if-shell -F -t ${pane} '#{bracket_paste_flag}' '${paste}' 'display-message -p ${REFUSED} ; delete-buffer -b ${buffer}'` : paste;
      // The server searches the screen again in the same command as the paste: tmux reads no pane output between the
      // two, so a menu it has drawn after the read above is seen here. What it has not drawn yet is not (clips.md C7).
      const out = tmux([
        "if-shell", "-F", "-t", pane, MENU_ON_SCREEN,
        `display-message -p ${MENU_OPEN} ; delete-buffer -b ${buffer}`,
        pasteChecked,
      ]);
      const printed = out.split("\n").map((l) => l.trim());
      if (printed.includes(MENU_OPEN)) throw new TypeFailed(MENU_SENTENCE(key), "menu");
      if (printed.includes(REFUSED)) throw new TypeFailed(`nothing was sent: ${key} does not take a multi-line paste; copy the clip instead`, "no-multiline");
    } catch (err) {
      host.run(["delete-buffer", "-b", buffer]);
      throw err;
    }
  }
}
