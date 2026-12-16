/**
 * The crowd's hook seam (road-to-a-crowd-that-asks-before-it-arrives 3.5): a
 * synchronous Claude Code PreToolUse hook that `hooks install` puts beside the
 * protection brake (guard.ts). An agent acts through tool calls, and every one
 * of them passes this hook before it runs. It refuses:
 *
 *  - a write tool (Write, Edit, MultiEdit, NotebookEdit) aimed at the window's
 *    proof folder `<root>/crowd-confirm` or at `<root>/crowd-runs.json` and its
 *    lock and temp siblings, also by another case where the file system ignores
 *    case and through a symlinked folder (the path the tool names is resolved);
 *  - a Bash command that names the proof folder, the token variable or
 *    crowd-runs.json, or that changes crowd state for the person through the
 *    crowd CLI (`… crowd on`, `… crowd answer … --start`, anything with
 *    `--from-window`);
 *  - a Bash command whose load runner (k6, autocannon, a remote `playwright test`
 *    with many workers, …) lands anywhere but this machine, or on it past the
 *    local ceiling, or runs on the runner's own cloud (`k6 cloud`); a `playwright
 *    test` with more whole-number workers than the ceiling's visitors wherever it
 *    points; and a runner (or a visitor flag with a URL) in a line the seam
 *    cannot read whole (a substitution, a here-document, an unterminated quote).
 *    The same decision runs on every line the command runs inside itself
 *    (`sh -c '…'`, `bash.exe -c '…'`, `eval '…'`, three levels deep), and a
 *    runner started as `k6.exe` or `autocannon.cmd` counts as the runner.
 * In Codex a file write is `apply_patch` with the whole patch as its command:
 * every path the patch adds, updates, deletes or moves a file to is decided as a
 * write tool's path, and a patch the seam cannot read with certainty is refused.
 * A crowd run goes through `crowd ask`; the person starts it.
 *
 * What it cannot see, stated rather than hidden: what a script file does when it
 * runs later, text built or encoded so the names never appear (base64, string
 * building, globs), Codex sessions whose hooks the person has not approved in
 * Codex (codex-hooks.ts installs this seam there on `Bash` and `apply_patch`,
 * crowd 3.8; Codex runs it only once approved), agy sessions (no hook there can
 * hold a tool call), Claude and Codex profiles without Agent Nexus hooks, and a process that left every
 * agent's tree with a stripped environment. Symlinks are followed for the
 * file-writing tools only; a Bash command is checked on its text, so a link made
 * earlier without naming the crowd files (from a glob, say) and written through
 * later is not seen. Anything that stops the CLI from running the seam lets the
 * call through (see SEAM_BODY). A boundary inside one OS user cannot be made
 * unforgeable without an OS identity; that is the owner's question.
 *
 * Cost: the shell command answers ordinary Bash calls itself and starts
 * agent-nexus only when the payload names a runner, a visitor flag or a crowd
 * word, or when the tool writes a file (a symlink can hide the folder's name).
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { HookAnswer } from "./guard.js";
import { classify, decideLoad, lex, LOAD_RUNNERS, LOCAL_LOAD_CEILING, recognizeLoad, resolveTarget, unknownLoad, type Segment } from "./vendor/harness/index.js";

export const SEAM_MARKER = "asw_crowd_seam";
export const SEAM_MATCHER = "Bash|Write|Edit|MultiEdit|NotebookEdit";
/** Codex's tool names for the same calls (0.6, codex-cli 0.172.0): its shell is `Bash`, every file write is `apply_patch`. */
export const CODEX_SEAM_MATCHER = "Bash|apply_patch";
const WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** The harness's visitor flags (loadcmd.ts keeps them private); a test holds the two lists equal. */
export const SEAM_VISITOR_FLAGS: readonly string[] = ["-c", "-u", "--concurrency", "--connections", "--users", "--vus", "--clients", "--visitors", "--workers", "--threads"];

/** Words that make the shell hand the call to agent-nexus, matched anywhere, any case. */
const CROWD_WORDS = ["crowd", "crowd-confirm", "crowd-runs", "crowd-ramps", "agent_nexus_crowd_confirm"];

/**
 * The shell prefilter, one extended regular expression that reads the same in
 * grep -E and in JavaScript (no POSIX classes, no backslash in a bracket). It
 * runs on Claude's JSON, where a newline in the command is the two characters
 * `\n`, so a name may follow `\n`, `\t` or `\r` as well as any non-word character.
 * A visitor flag must not follow a word character, `/`, `.`, `_` or `-`:
 * Claude's transcript paths hold `/-Users-…`, which must not start node on every
 * call. The expression holds no single quote, so the shell can quote it whole.
 */
const START = "(^|[^A-Za-z0-9]|\\\\[nrt])";
const FLAG_START = "(^|[^A-Za-z0-9/._-]|\\\\[nrt])";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RUNNER_PART = `${START}(${LOAD_RUNNERS.map(escape).join("|")})([^A-Za-z0-9]|$)`;
const FLAG_PART = `${FLAG_START}(${SEAM_VISITOR_FLAGS.map(escape).join("|")})`;
export const SEAM_PREFILTER = [RUNNER_PART, FLAG_PART, `(${CROWD_WORDS.map(escape).join("|")})`].join("|");
/** The runner and visitor-flag parts alone, on a raw command line. */
const RUNNER_RE = new RegExp(RUNNER_PART, "i");
/** Case-sensitive: `-C` (git's folder flag) is not `-c`. The shell prefilter may stay case-blind; it only decides whether node runs. */
const FLAG_RE = new RegExp(FLAG_PART);
/** A runner, or a visitor flag with a URL on the line (unknownLoad needs one too, so a bare `git push -u` is no load). */
const loadShaped = (command: string): boolean => RUNNER_RE.test(command) || (FLAG_RE.test(command) && /:\/\//.test(command));

/** `bin` as one sh word: as it is when plain, else single-quoted (hooks.ts quotes the relay the same way). */
const shWord = (bin: string): string => (/^[A-Za-z0-9_./-]+$/.test(bin) ? bin : `'${bin.replace(/'/g, "'\\''")}'`);

/**
 * POSIX sh: read the payload once; a Bash call with nothing the prefilter knows
 * ends here with exit 0 and no output; any other call goes to `<bin> __crowd-seam`,
 * whose answer (a deny, or nothing) is printed and the hook exits 0. Only that
 * answer blocks a call.
 *
 * When `<bin> __crowd-seam` exits non-zero for any reason (the binary is not on
 * the hook's PATH, an explicit path moved, an older agent-nexus without
 * `__crowd-seam`, a crash), the hook prints nothing on stdout, a note on stderr,
 * and exits 0: the call goes through unchecked. Claude started from a desktop app
 * or an editor often has a short PATH, and blocking every write there would stop
 * all work in every profile with these hooks; the seam itself never exits
 * non-zero on its own errors (cmdCrowdSeam answers them with a refusal). The
 * trade-off, stated: anything that stops the CLI from running the seam lets the
 * call through. An agent cannot change this hook's environment, but it can start
 * a nested `claude` with a trimmed PATH or with an older agent-nexus first on
 * PATH, and that session's calls pass unchecked; its forged start is still
 * refused by the CLI below an agent (crowd-answerer.ts windowRefusal).
 */
const SEAM_BODY = `p=$(cat); if printf '%s' "$p" | grep -qiE '${SEAM_PREFILTER}' || ! printf '%s' "$p" | grep -qE '"tool_name" *: *"Bash"'; then if o=$(printf '%s' "$p" | "$b" __crowd-seam); then [ -z "$o" ] || printf '%s\\n' "$o"; else echo "agent-nexus crowd seam: $b could not check this tool call; it was not checked" >&2; fi; fi`;
const SEAM_HEAD = "b=";
const SEAM_TAIL = `; ${SEAM_BODY}`;

export function crowdSeamCommand(bin = "agent-nexus"): string {
  return `${SEAM_HEAD}${shWord(bin)}${SEAM_TAIL}`;
}

export function buildCrowdSeamEntry(bin = "agent-nexus"): Record<string, unknown> {
  return { asw_managed: true, [SEAM_MARKER]: true, matcher: SEAM_MATCHER, hooks: [{ type: "command", command: crowdSeamCommand(bin), timeout: 10, asw_managed: true }] };
}

const isSeam = (e: any): boolean => !!e && typeof e === "object" && e[SEAM_MARKER] === true;

type Settings = Record<string, any>;

/** Is `command` the seam's command for some bin (for `bin`, when given)? Codex's hooks.json carries no marker, so codex-hooks.ts knows its seam group by this. */
export function isSeamCommand(command: unknown, bin?: string): boolean {
  if (typeof command !== "string") return false;
  if (bin !== undefined) return command === crowdSeamCommand(bin);
  return command.length > SEAM_HEAD.length + SEAM_TAIL.length && command.startsWith(SEAM_HEAD) && command.endsWith(SEAM_TAIL);
}

/**
 * Exactly one seam entry on PreToolUse, on the seam's matcher, holding exactly
 * one synchronous handler with the seam's command (that bin's, when given).
 * Anything else is not installed, so `hooks status` migrates it. Pure.
 */
export function crowdSeamInstalled(settings: Settings, bin?: string): boolean {
  const arr = settings.hooks?.PreToolUse;
  if (!Array.isArray(arr)) return false;
  const mine = arr.filter(isSeam);
  if (mine.length !== 1) return false;
  const e = mine[0];
  const h = Array.isArray(e.hooks) && e.hooks.length === 1 ? e.hooks[0] : null;
  return e.matcher === SEAM_MATCHER && !!h && h.type === "command" && !("async" in h) && isSeamCommand(h.command, bin);
}

/** Pure: settings with exactly one current seam entry; the user's entries kept in place. */
export function withCrowdSeamHook(settings: Settings, bin = "agent-nexus"): Settings {
  const hooks: Settings = { ...(settings.hooks ?? {}) };
  const arr: any[] = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse : [];
  hooks.PreToolUse = [...arr.filter((e) => !isSeam(e)), buildCrowdSeamEntry(bin)];
  return { ...settings, hooks };
}

// ---------- the decision ----------

export interface SeamContext {
  /** The CLI's state root (AGENT_SWITCH_HOME, else ~/.agent-switch). */
  root: string;
  platform?: NodeJS.Platform;
  /** Resolves symlinks of an existing path; throws when it does not exist. */
  realpath?: (p: string) => string;
}

const ALLOW: HookAnswer = { stdout: "" };
const WAY = "A crowd run goes through `agent-nexus crowd ask …`; the person starts it in the Agent Nexus window or their own terminal.";

function deny(what: string): HookAnswer {
  return {
    stdout: JSON.stringify({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `Refused by Agent Nexus: ${what}. ${WAY}` },
    }),
  };
}

/** The path module of the platform the decision is for. */
const pathFor = (platform: NodeJS.Platform): path.PlatformPath => (platform === "win32" ? path.win32 : path.posix);

/** `p` with the longest existing ancestor resolved through its symlinks; null when nothing resolves. */
function viaLinks(p: string, P: path.PlatformPath, realpath: (p: string) => string): string | null {
  let head = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return P.join(realpath(head), ...tail);
    } catch {
      const up = P.dirname(head);
      if (up === head) return null;
      tail.unshift(P.basename(head));
      head = up;
    }
  }
}

/**
 * Is `file` a crowd store an agent may not write: at or below the proof folder, crowd-runs.json or a
 * `crowd-runs.json.*` sibling (its lock folder included), or the ramp store crowd-ramps.json, which holds
 * the ramps switch only the person turns on (capacity roadmap 3.1), and its siblings.
 */
function protectedFile(file: string, roots: string[], P: path.PlatformPath, fold: boolean): boolean {
  const norm = (s: string) => (fold ? s.toLowerCase() : s);
  const f = norm(file);
  return roots.some((r) => {
    const rel = P.relative(norm(r), f);
    if (rel === "" || rel.startsWith("..") || P.isAbsolute(rel)) return false;
    const first = rel.split(P.sep)[0]!;
    return first === "crowd-confirm" || first === "crowd-runs.json" || first.startsWith("crowd-runs.json.") || first === "crowd-ramps.json" || first.startsWith("crowd-ramps.json.");
  });
}

/** Why writing `raw` (as `tool` names it, relative to `cwd`) is refused, or null when it is not a crowd store. */
function pathRefusal(tool: string, raw: unknown, cwd: string | undefined, ctx: SeamContext): string | null {
  const platform = ctx.platform ?? process.platform;
  const P = pathFor(platform);
  const realpath = ctx.realpath ?? ((p: string) => fs.realpathSync.native(p));
  if (typeof raw !== "string" || raw === "") return `${tool} without a path the crowd seam can check`;
  if (!P.isAbsolute(raw) && !(cwd && P.isAbsolute(cwd))) return `${tool} of a relative path without a folder to resolve it in`;
  const file = P.resolve(cwd ?? "", raw);
  const linked = viaLinks(file, P, realpath);
  const rootLinked = viaLinks(P.resolve(ctx.root), P, realpath);
  const roots = [P.resolve(ctx.root), ...(rootLinked ? [rootLinked] : [])];
  const fold = platform === "darwin" || platform === "win32";
  const hit = [file, ...(linked ? [linked] : [])].some((f) => protectedFile(f, roots, P, fold));
  return hit ? `${tool} of ${raw}, a crowd file only Agent Nexus writes (the window's confirmation or the crowd store)` : null;
}

function writeDecision(tool: string, input: Record<string, unknown>, cwd: string | undefined, ctx: SeamContext): HookAnswer {
  const why = pathRefusal(tool, tool === "NotebookEdit" ? input.notebook_path : input.file_path, cwd, ctx);
  return why ? deny(why) : ALLOW;
}

/** A patch file line: the paths Codex's `apply_patch` adds, updates, deletes or moves a file to. */
const PATCH_FILE_LINE = /^\*\*\* (Add File|Update File|Delete File|Move to): (.*)$/;
/** The patch's own markers, which name no file. */
const PATCH_MARKER = /^\*\*\* (Begin Patch|End Patch|End of File)$/;

/**
 * Every path a Codex patch writes, in order: `*** Add File:`, `*** Update
 * File:`, `*** Delete File:` and the target of `*** Move to:` (the source of a
 * move is its Update line). Paths are as the patch names them, relative to the
 * call's `cwd` unless absolute. A header is read with blanks around it, so a
 * patch wrapped in a here-document reads the same. Null when the seam cannot
 * read the patch with certainty: no file line, an empty path, or a line that
 * starts like a header (`***` in the first column) the seam does not know
 * (another case, a missing space, a header Codex may add later). A context line
 * that only quotes a header is read as one more path, which can only add a
 * refusal.
 */
export function patchPaths(text: string): string[] | null {
  const paths: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    const m = PATCH_FILE_LINE.exec(t);
    if (m) {
      const p = m[2]!.trim();
      if (p === "") return null;
      paths.push(p);
      continue;
    }
    if (raw.startsWith("***") && !PATCH_MARKER.test(t)) return null;
  }
  return paths.length > 0 ? paths : null;
}

function patchDecision(input: Record<string, unknown>, cwd: string | undefined, ctx: SeamContext): HookAnswer {
  if (typeof input.command !== "string") return deny("apply_patch without a patch the crowd seam can read");
  const paths = patchPaths(input.command);
  if (!paths) return deny("apply_patch the crowd seam cannot read with certainty (no file line it knows, an empty path or an unknown header)");
  for (const raw of paths) {
    const why = pathRefusal("apply_patch", raw, cwd, ctx);
    if (why) return deny(why);
  }
  return ALLOW;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "ash", "fish"]);
const WRAPPERS = new Set(["sudo", "env", "nohup", "nice", "time", "timeout", "command", "exec", "xargs", "stdbuf"]);
const flagged = (w: string, f: string) => w === f || w.startsWith(`${f}=`);
/** How deep the seam looks into `sh -c` and `eval`; a runner below that is refused unread. */
const MAX_DEPTH = 3;

/** A word's file name, lower case: after the last `/` or `\`. */
const base = (w: string) => (w.split(/[\\/]/).pop() ?? "").toLowerCase();
/** A program word's name without a Windows `.exe` or `.cmd`: `C:\Git\bin\bash.exe` → `bash`. */
const prog = (w: string) => base(w).replace(/\.(exe|cmd)$/, "");
/**
 * Is `w` a shell? By name, or a Windows path the lexer read inside double quotes,
 * where it drops each backslash (`"C:\Git\bin\bash.exe"` reaches the seam as
 * `C:Gitbinbash.exe`): a drive letter and a name ending in a shell's `.exe`.
 * That errs towards looking into more lines, never fewer.
 */
const isShell = (w: string) => SHELLS.has(prog(w)) || (/^[A-Za-z]:/.test(w) && [...SHELLS].some((sh) => w.toLowerCase().endsWith(`${sh}.exe`)));
/** The index of the program word, past wrappers (`env`, `sudo`, `timeout 5`, …), their flags and `NAME=value` words. */
function programAt(words: string[]): number {
  let i = 0;
  while (i < words.length && (WRAPPERS.has(prog(words[i]!)) || (i > 0 && (words[i]!.startsWith("-") || /^\d+[smhd]?$/.test(words[i]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!))))) i++;
  return i;
}

/** The command lines a segment runs inside itself: `sh -c '…'`, `eval '…'`. */
function nested(words: string[]): string[] {
  const i = programAt(words);
  const head = words[i] ?? "";
  if (prog(head) === "eval") return [words.slice(i + 1).join(" ")];
  if (!isShell(head)) return [];
  for (let j = i + 1; j < words.length; j++) {
    const w = words[j]!;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(w) && words[j + 1] !== undefined) return [words[j + 1]!];
  }
  return [];
}

/** A here-document (`<<`, `<<-`), not a here-string (`<<<`): the lines it feeds are not on the command line the seam reads. */
const HEREDOC_RE = /(^|[^<])<<(?!<)/;

/** The crowd CLI itself: `agent-nexus` (a package name or version may come with it) or a script it runs from (`…/dist/index.js`). */
function isCrowdCli(word: string): boolean {
  const b = base(word).replace(/@[^@]*$/, "");
  return /^agent-nexus(\.exe|\.cmd|\.ps1)?$/.test(b) || /\.(c|m)?js$/.test(b);
}

/** Why a segment changes crowd state for the person, or null: the crowd CLI, `crowd`, then its subcommand as the next non-flag word. */
function crowdChange(seg: Segment): string | null {
  const words = seg.words.map((w) => w.toLowerCase());
  for (let at = 1; at < words.length; at++) {
    if (words[at] !== "crowd" || !isCrowdCli(words[at - 1]!)) continue;
    const after = words.slice(at + 1);
    const sub = after.find((w) => !w.startsWith("-"));
    if (after.some((w) => flagged(w, "--from-window"))) return "a crowd command with --from-window, the window's own call";
    if (sub === "on") return "`crowd on`, which lifts the person's kill switch";
    if (sub === "ramp" && after.filter((w) => !w.startsWith("-"))[1] === "on") return "`crowd ramp on`, which only the person turns on";
    if (sub === "answer" && after.some((w) => flagged(w, "--start"))) return "`crowd answer --start`, which only the person gives";
  }
  return null;
}

/** The first crowd state change in a command line, looking into `sh -c` and `eval` (depth-bounded). */
function crowdChangeIn(command: string, depth = 0): string | null {
  const lexed = lex(command);
  const mentionsCrowd = /(^|[^a-z0-9_-])crowd([^a-z0-9_-]|$)/i.test(command);
  if (mentionsCrowd && (lexed.unknown || HEREDOC_RE.test(command))) return `a crowd command the crowd seam cannot read with certainty (${lexed.unknown ?? "a here-document"})`;
  for (const seg of lexed.segments) {
    const why = crowdChange(seg);
    if (why) return why;
    if (depth < MAX_DEPTH) for (const inner of nested(seg.words)) {
      const w = crowdChangeIn(inner, depth + 1);
      if (w) return w;
    }
  }
  return null;
}

/** A playwright test run's worker count when it is a whole number (`--workers N`, `--workers=N`, `-j N`, `-jN`); a percentage is not one. */
function playwrightWorkers(words: string[]): number | null {
  const at = words.findIndex((w, i) => prog(w) === "playwright" && words[i + 1] === "test");
  if (at < 0) return null;
  let n: number | null = null;
  const rest = words.slice(at + 2);
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]!;
    let v: string | undefined;
    if (w === "--workers" || w === "-j") v = rest[++i];
    else if (w.startsWith("--workers=")) v = w.slice(10);
    else if (/^-j=?\d/.test(w)) v = w.slice(2).replace(/^=/, "");
    if (v !== undefined && /^\d+$/.test(v)) n = Number(v);
  }
  return n;
}

/** Hosts a line's load lands on, where the line says. */
function loadHosts(segments: Segment[]): string[] {
  const hosts = new Set<string>();
  for (const seg of segments) {
    const r = recognizeLoad(seg.words, { env: seg.env }) ?? unknownLoad(seg.words);
    for (const h of r?.hosts ?? []) hosts.add(h);
  }
  return [...hosts];
}

const OFF_MACHINE = "a load runner that would run off this machine (on the runner's own cloud), whatever host it names";
const PAST = "a load leaves this machine or exceeds the local ceiling only as a crowd run";

/**
 * A runner started as `k6.exe`, `ab.exe`, `autocannon.cmd`, …: the harness knows
 * the runners by their bare names only, so the seam reads the words with the
 * stem in its place and decides that load as it decides a classified one.
 */
function exeRunnerRefusal(seg: Segment): string | null {
  const i = programAt(seg.words);
  const word = seg.words[i];
  if (word === undefined || !/\.(exe|cmd)$/i.test(base(word))) return null;
  const stem = prog(word);
  if (!(LOAD_RUNNERS as readonly string[]).includes(stem)) return null;
  const words = [stem, ...seg.words.slice(i + 1)];
  const r = recognizeLoad(words, { env: seg.env }) ?? unknownLoad(words);
  if (!r) return null;
  if (r.outward) return `${OFF_MACHINE} (${r.object})`;
  const local = !r.remote && r.hosts.length > 0 && r.hosts.every((h) => resolveTarget({ hosts: [h] }).class === "local");
  if (local && r.load && decideLoad({ load: r.load, target: "local" }).verdict === "run") return null;
  const where = r.hosts.length && !local ? ` on ${r.hosts.join(", ")}` : local ? " past the local ceiling" : " on a host the line does not name";
  return `a load runner (${r.object})${where}; ${PAST}`;
}

/**
 * The load decision for one command line, then for every line it runs inside
 * itself (`sh -c`, `eval`, depth-bounded): a runner or visitor flag in a part the
 * seam cannot read, too many playwright workers, a runner on a vendor's cloud, or
 * a load anywhere but this machine within the local ceiling. Null: nothing refused.
 */
function loadRefusal(command: string, cwd: string | undefined, root: string, depth: number): string | null {
  const shaped = loadShaped(command);
  let lexed: ReturnType<typeof lex>;
  try {
    lexed = lex(command);
  } catch {
    return shaped ? "a load runner or visitor count in a command the crowd seam cannot read with certainty (a line the lexer cannot read)" : null;
  }
  // A runner or a visitor flag in a line the seam cannot read whole: the load may hide in the unread part.
  if (shaped) {
    const unread = lexed.unknown ?? (HEREDOC_RE.test(command) ? "a here-document" : null);
    if (unread) return `a load runner or visitor count in a command the crowd seam cannot read with certainty (${unread})`;
  }
  // The lines this one runs inside itself, each decided like a line of its own.
  for (const seg of lexed.segments) {
    for (const inner of nested(seg.words)) {
      if (depth >= MAX_DEPTH) {
        if (loadShaped(inner)) return `a load runner or visitor count nested deeper than the crowd seam reads (${MAX_DEPTH} levels of sh -c or eval)`;
        continue;
      }
      const why = loadRefusal(inner, cwd, root, depth + 1);
      if (why) return why;
    }
  }
  let effects;
  try {
    effects = classify({ tool: "Bash", input: { command } }, { project: cwd ?? root, ...(cwd ? { cwd } : {}) }).effects;
  } catch {
    return "a command the crowd seam cannot classify";
  }
  // An unknown effect over a whole line (not one unknown program) is a line classify could not split.
  if (shaped && effects.some((e) => e.verb === "unknown" && /\s/.test(e.object))) return "a load runner or visitor count in a command the crowd seam cannot read with certainty (a line the classifier cannot split)";
  for (const seg of lexed.segments) {
    const workers = playwrightWorkers(seg.words);
    if (workers !== null && workers > LOCAL_LOAD_CEILING.maxVisitors) return `a playwright test run with ${workers} workers, over the local ceiling of ${LOCAL_LOAD_CEILING.maxVisitors} visitors whatever the host`;
    const exe = exeRunnerRefusal(seg);
    if (exe) return exe;
  }
  for (const e of effects) {
    if (e.verb !== "load") continue;
    if (e.outward) return `${OFF_MACHINE} (${e.object})`;
    const within = e.target === "local" && e.load !== undefined && decideLoad({ load: e.load, target: "local" }).verdict === "run";
    if (within) continue;
    let hosts: string[] = [];
    try {
      hosts = loadHosts(lexed.segments);
    } catch {
      // The host stays unnamed.
    }
    const where = hosts.length ? ` on ${hosts.join(", ")}` : e.target === "local" ? " past the local ceiling" : " on a host the line does not name";
    return `a load runner (${e.object})${where}; ${PAST}`;
  }
  // A subshell or group glues its parenthesis or brace to the first word (`(ab -n …)`),
  // which hides the runner's name from the lexer: decide the line once more without them,
  // last, so it only adds refusals the checks above did not already give.
  if (/[(){}]/.test(command) && depth < MAX_DEPTH) {
    const bare = command.replace(/[(){}]/g, " ");
    const why = loadRefusal(bare, cwd, root, depth + 1);
    if (why) return why;
  }
  return null;
}

function bashDecision(command: string, cwd: string | undefined, root: string): HookAnswer {
  if (/crowd-confirm|agent_nexus_crowd_confirm/i.test(command)) return deny("a command naming the window's confirmation (its folder or its token), which only the window writes");
  if (/crowd-runs\.json/i.test(command)) return deny("a command naming crowd-runs.json, the crowd store only Agent Nexus writes; read it with `agent-nexus crowd list|show`");
  if (/crowd-ramps\.json/i.test(command)) return deny("a command naming crowd-ramps.json, the ramp store (with the ramps switch only the person turns on) only Agent Nexus writes; read it with `agent-nexus crowd ramp list|show`");
  let change: string | null;
  try {
    change = crowdChangeIn(command);
  } catch {
    return deny("a command the crowd seam cannot read");
  }
  if (change) return deny(`${change}`);
  const why = loadRefusal(command, cwd, root, 0);
  return why ? deny(why) : ALLOW;
}

/** One seam call. `payload` is Claude Code's stdin JSON. Pure but for `ctx.realpath`; an error inside is a refusal. */
export function crowdSeam(payload: unknown, ctx: SeamContext): HookAnswer {
  try {
    return decideCall(payload, ctx);
  } catch {
    return deny("a tool call the crowd seam could not check");
  }
}

function decideCall(payload: unknown, ctx: SeamContext): HookAnswer {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return deny("a tool call the crowd seam cannot read");
  const p = payload as Record<string, unknown>;
  if (p.hook_event_name !== "PreToolUse") return ALLOW;
  if (typeof p.tool_name !== "string") return deny("a tool call the crowd seam cannot read");
  const input = p.tool_input && typeof p.tool_input === "object" ? (p.tool_input as Record<string, unknown>) : {};
  const cwd = typeof p.cwd === "string" && p.cwd !== "" ? p.cwd : undefined;
  if (WRITE_TOOLS.has(p.tool_name)) return writeDecision(p.tool_name, input, cwd, ctx);
  if (p.tool_name === "apply_patch") return patchDecision(input, cwd, ctx);
  if (p.tool_name === "Bash") {
    if (typeof input.command !== "string") return deny("a Bash call without a command the crowd seam can read");
    return bashDecision(input.command, cwd, ctx.root);
  }
  return ALLOW;
}

/** The seam on the hook's raw stdin: text that does not parse is refused. */
export function crowdSeamFromText(text: string, root: string): HookAnswer {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    return deny("a tool call the crowd seam cannot read");
  }
  return crowdSeam(payload, { root });
}

export interface SeamIO {
  read: () => string;
  write: (text: string) => void;
}

/**
 * `agent-nexus __crowd-seam`: stdin in, the answer out, always exit 0. The hook
 * lets a call through when this command fails, so it must not fail on its own
 * errors: anything that goes wrong here is answered with a refusal.
 */
export function cmdCrowdSeam(root: string, io: SeamIO = { read: () => fs.readFileSync(0, "utf8"), write: (t) => void process.stdout.write(t) }): void {
  let stdout: string;
  try {
    stdout = crowdSeamFromText(io.read(), root).stdout;
  } catch {
    stdout = deny("a tool call the crowd seam could not check").stdout;
  }
  if (stdout) io.write(stdout + "\n");
}
