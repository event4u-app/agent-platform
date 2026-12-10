/**
 * `agent-nexus workflows <session> [--json] [--live] [--line RUN/LID]`:
 * what a session orchestrates — its Workflow runs, the agent-config bracket
 * runs ("arena") it drives, and the council runs it started — read-only, for
 * the board view. `sessions --json` carries only the compact `workflows` and
 * `boards` fields; this is the detail the board polls while it is open.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { bracketRoot, bracketRuns, readBracket, readLineOutput, recordedExchangeFile, setRunName, type BracketView } from "../bracket.js";
import { councilNames, councilRoot, liveRoot, readCouncils, readLiveHistory, readLiveLogs, writeInbox, type CouncilView, type InboxMessage, type LiveHistory } from "../council-runs.js";
import { foldLive } from "../council-live-fold.js";
import { openTool, readConfined, readTail, sessionFolder } from "../lineage.js";
import { die, ROOT } from "../profiles.js";
import { readWorkflows, summarize, workflowRecordsDir, type WorkflowRun, type WorkflowSummary } from "../workflows.js";
import { readSessionHeader } from "../sessions.js";
import { MarkMemo, marksText } from "../board-marks.js";
import { target } from "./bridge.js";

/** How much of the parent transcript is searched for the runs it names. */
export const MENTION_BYTES = 8 * 1024 * 1024;
/** A transcript written this recently counts as a live session when the caller does not say. */
const LIVE_WINDOW_MS = 10 * 60 * 1000;
/** The session-list poll reads only this much of a live session to see whether it drives a board. */
export const BOARD_HINT_BYTES = 1024 * 1024;

export interface Orchestration {
  key: string;
  live: boolean;
  workflows: WorkflowRun[];
  brackets: BracketView[];
  councils: CouncilView[];
  /** The session runs a council command right now (no file until it ends). */
  councilRunning?: { doing: string };
}

/** What a session wrote that can name a run: its transcript's tail and its workflow scripts and arguments. */
export function mentionsOf(transcript: string, runs: readonly WorkflowRun[], bytes = MENTION_BYTES): string {
  const parts = [readTail(transcript, bytes)];
  const folder = sessionFolder(transcript);
  if (folder) {
    const dir = path.join(workflowRecordsDir(folder), "scripts");
    try {
      for (const n of fs.readdirSync(dir)) if (n.endsWith(".js")) parts.push(readConfined(folder, path.join(dir, n), 256 * 1024)?.text ?? "");
    } catch {
      /* no scripts */
    }
  }
  for (const r of runs) if (r.args !== undefined) parts.push(JSON.stringify(r.args));
  return parts.join("\n");
}

/** Bracket runs a session's text names by their folder. Pure over the inputs. */
export function namedBrackets(runs: readonly string[], mentions: string): string[] {
  return runs.filter((r) => mentions.includes(`runtime/bracket/${r}`) || mentions.includes(`bracket/${r}/`));
}

/** In-process marks when the caller keeps none on disk. */
const PROCESS_MARKS = new MarkMemo();
/** Where `sessions` and `workflows` keep what each transcript names, across polls. */
export const marksFile = (root: string) => path.join(root, "board-marks.json");

const COUNCIL_CALL = /\bcouncil[:_ ]|ai_council|council_cli/i;

/**
 * Everything a session orchestrates, read now. `cwds`: the folders the
 * session worked in — a session that moved (a resume in a worktree) keeps
 * its runs where it started them, so every one is searched; a run found in
 * two of them counts once.
 */
export function readOrchestration(transcript: string, cwds: string | readonly string[], key: string, live: boolean, memo: MarkMemo = PROCESS_MARKS): Orchestration {
  const folders = [...new Set(typeof cwds === "string" ? [cwds] : cwds)];
  const workflows = readWorkflows(transcript, live, true);
  // The whole transcript names the runs, as on the session row (audit 84).
  const mentions = `${mentionsOf(transcript, workflows)}\n${marksText(memo.marks(transcript))}`;
  const brackets: BracketView[] = [];
  const councils: CouncilView[] = [];
  for (const cwd of folders) {
    const root = bracketRoot(cwd);
    if (root)
      for (const r of namedBrackets(bracketRuns(root), mentions)) {
        const b = readBracket(cwd, r, workflows);
        if (b && !brackets.some((x) => x.run === b.run)) brackets.push(b);
      }
    for (const c of readCouncils(cwd, mentions, live)) if (!councils.some((x) => x.name === c.name)) councils.push(c);
  }
  const out: Orchestration = { key, live, workflows, brackets, councils };
  if (live) {
    const doing = openTool(readTail(transcript, BOARD_HINT_BYTES));
    if (doing && doing.startsWith("Bash") && COUNCIL_CALL.test(doing)) out.councilRunning = { doing };
  }
  return out;
}

/** One bracket run in a session row: enough to say who is left without opening the board. */
export interface BracketSummary {
  run: string;
  round: number;
  phase: BracketView["phase"];
  alive: number;
  total: number;
  champion: string | null;
  /** The run's name and, once decided, its decision (src/run-names.ts); absent in summaries written before them. */
  name?: string;
  decision?: string;
}

export interface BoardFields {
  workflows?: WorkflowSummary[];
  boards?: ("bracket" | "council")[];
  brackets?: BracketSummary[];
  /** A council table of this session listens right now (agent-config live.jsonl). */
  councilLive?: boolean;
  /** `/panel decide|review` runs the transcript shows, oldest first. */
  panels?: PanelSummary[];
}

/** One panel run in a session row. */
export interface PanelSummary {
  command: string;
  args: string;
  running: boolean;
}

/**
 * The compact fields `sessions --json` adds to a Claude row: workflow
 * summaries, which boards the session's text names, its `/panel` runs, and —
 * for a named bracket — its round and who is left. The whole transcript
 * counts, ended or not: `memo` remembers what it names, so each byte is read
 * once (audit 83, 84). `cwd`: where the session runs now; where it started is
 * searched too.
 */
export function boardFields(transcript: string, live: boolean, cwd?: string, memo: MarkMemo = PROCESS_MARKS): BoardFields {
  const out: BoardFields = {};
  const runs = readWorkflows(transcript, live, false);
  if (runs.length) out.workflows = runs.map(summarize);
  const marks = memo.marks(transcript);
  if (marks.panels.length) {
    // The newest panel runs while it is the newest invocation of a live session that has a tool open.
    const busy = live && !!openTool(readTail(transcript, BOARD_HINT_BYTES));
    const newest = marks.panels[marks.panels.length - 1]!;
    out.panels = marks.panels.map((p) => ({ command: p.command, args: p.args, running: busy && p === newest && p.at >= marks.lastInvocation }));
  }
  if (!cwd) return out;
  // The marks cover every whole line of the transcript, so no tail read is needed.
  const mentions = `${marksText(marks)}\n${mentionsOf(transcript, [], 0)}`;
  // Most sessions name no run folder at all: their folders are not read.
  const namesBracket = mentions.includes("bracket/");
  const namesCouncil = mentions.includes("responses/");
  if (!namesBracket && !namesCouncil) return out;
  // Every agent-config session carries rule and skill text that names councils
  // and brackets, so a word is no evidence: only a run's own folder or file is.
  const folders = sessionCwds({ cwd, transcript }).filter((c) => bracketRoot(c) || councilRoot(c) || liveRoot(c));
  const boards: ("bracket" | "council")[] = [];
  const brackets: BracketSummary[] = [];
  let council = false;
  for (const dir of folders) {
    const bRoot = namesBracket ? bracketRoot(dir) : null;
    if (bRoot)
      for (const b of namedBrackets(bracketRuns(bRoot), mentions).map((r) => readBracket(dir, r, [], { exchange: false })))
        if (b && !brackets.some((x) => x.run === b.run)) brackets.push({ run: b.run, round: b.round, phase: b.phase, alive: b.lines.filter((l) => l.status === "alive").length, total: b.lines.length, champion: b.champion, ...(b.name && (b.nameBy === "user" || b.nameBy === "agent") ? { name: b.name } : {}), ...(b.decision && b.decisionBy !== "id" ? { decision: b.decision } : {}) });
    if (!namesCouncil) continue;
    const cRoot = councilRoot(dir);
    const named = cRoot ? councilNames(cRoot, mentions) : { files: [], debates: [] };
    const tables = readLiveLogs(dir, mentions, live);
    if (named.files.length || named.debates.length || tables.length) council = true;
    if (tables.some((t) => t.live?.listening)) out.councilLive = true;
  }
  if (brackets.length) {
    out.brackets = brackets;
    boards.push("bracket");
  }
  if (council) boards.push("council");
  if (boards.length) out.boards = boards;
  return out;
}

/** The folders a session worked in: where it runs now (its last hook), and where its transcript says it started. */
export function sessionCwds(t: { cwd: string; transcript: string | null }): string[] {
  const started = t.transcript ? readSessionHeader(t.transcript).cwd : null;
  return [...new Set([t.cwd, ...(started ? [started] : [])])];
}

/** The inbox message the council flags ask for; null when none is given. Pure. */
export function councilMessage(flags: Record<string, string | boolean>): InboxMessage | null {
  const asked = [typeof flags.say === "string" ? "say" : null, flags.pause ? "pause" : null, flags.resume ? "resume" : null, flags.stop ? "stop" : null].filter(Boolean);
  if (asked.length > 1) throw new Error("say, pause, resume and stop are one at a time");
  if (typeof flags.say === "string") return { type: "say", text: flags.say };
  return flags.pause ? { type: "pause" } : flags.resume ? { type: "resume" } : flags.stop ? { type: "stop" } : null;
}

/**
 * `--council RUN --history`: a live table's whole log, read from the first of
 * the session's folders that has it — for the main window's history only (no
 * MCP tool, no remote rpc method reads it).
 */
export function councilHistory(cwds: readonly string[], run: string, sessionLive: boolean): ({ council: string } & LiveHistory) | { error: string } {
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(run) || run === "." || run === "..") return { error: `${run} is not a council run name` };
  for (const cwd of cwds) {
    const h = readLiveHistory(cwd, run, sessionLive);
    if (h) return { council: run, ...h };
  }
  return { error: `no live council ${run}` };
}

/** `--exchange RUN/MATCH/NAME`: exactly three parts, none of them a path step. Pure. */
export function exchangeSpec(spec: string): { run: string; match: string; name: string } | null {
  const parts = spec.split("/");
  if (parts.length !== 3 || parts.some((p) => !p || p === "." || p === ".." || p.includes("\\"))) return null;
  const [run, match, name] = parts as [string, string, string];
  return { run, match, name };
}

/** The session runs: the caller says so (`--live`), or its transcript was written in the last ten minutes. */
function sessionLive(transcript: string, flags: Record<string, string | boolean>): boolean {
  if (flags.live === true) return true;
  try {
    return Date.now() - fs.statSync(transcript).mtimeMs < LIVE_WINDOW_MS;
  } catch {
    return false;
  }
}

export function cmdWorkflows(arg: string | undefined, flags: Record<string, string | boolean>): void {
  if (!arg) die("usage: agent-nexus workflows <session> [--json] [--live] [--line RUN/LINE] [--exchange RUN/MATCH/FILE] [--council RUN --say TEXT|--pause|--resume|--stop|--history] [--arena RUN --name TEXT|--decision TEXT]");
  const t = target(arg);
  if (t.provider !== "claude" || !t.transcript) die("workflows reads Claude sessions only");
  if (typeof flags.council === "string" && flags.history === true) {
    const h = councilHistory(sessionCwds(t), flags.council, sessionLive(t.transcript, flags));
    if ("error" in h) return die(h.error);
    if (flags.json) return void console.log(JSON.stringify(h));
    const last = foldLive(h.events, h.council, h.sessionLive, { feedKeep: Infinity });
    return void console.log(`council ${h.council} · ${h.total} events${last ? ` · ${last.status} · ${last.feed.length} feed lines` : " · no start in the read"}${h.pruned ? " · pruned: the log's first lines are past the read bound" : ""}`);
  }
  if (typeof flags.council === "string") {
    let msg: InboxMessage | null;
    try {
      msg = councilMessage(flags);
    } catch (err) {
      return die((err as Error).message);
    }
    if (!msg) die("--council needs --say TEXT, --pause, --resume or --stop");
    const errors: string[] = [];
    for (const cwd of sessionCwds(t)) {
      try {
        writeInbox(cwd, flags.council, msg);
        if (flags.json) console.log(JSON.stringify({ key: t.key, council: flags.council, sent: msg.type }));
        return;
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
    die(errors[errors.length - 1] ?? "no live council");
  }
  if (typeof flags.arena === "string") {
    // The user names a run or its decision from the GUI; an empty text clears it.
    const field = typeof flags.name === "string" ? "name" : typeof flags.decision === "string" ? "decision" : null;
    if (!field) die("--arena needs --name TEXT or --decision TEXT");
    const text = String(flags[field] ?? "");
    const errors: string[] = [];
    for (const cwd of sessionCwds(t)) {
      const r = setRunName(cwd, flags.arena, field, text, "user");
      if (r.ok) {
        if (flags.json) console.log(JSON.stringify({ key: t.key, arena: flags.arena, [field]: text }));
        return;
      }
      errors.push(r.error);
    }
    die(errors[errors.length - 1] ?? `no arena ${flags.arena}`);
  }
  if (typeof flags.exchange === "string") {
    // A finished match's exchange only; an open match is the app's (main window) to show, never an agent's to read.
    const spec = exchangeSpec(flags.exchange);
    if (!spec) die(`--exchange needs RUN/MATCH/FILE, not ${flags.exchange}`);
    const errors: string[] = [];
    for (const cwd of sessionCwds(t)) {
      const r = recordedExchangeFile(cwd, spec.run, spec.match, spec.name);
      if (r.ok) {
        if (flags.json) return void console.log(JSON.stringify({ key: t.key, ...spec, text: r.text }));
        return void process.stdout.write(r.text);
      }
      errors.push(r.error);
    }
    die(errors.find((e) => /match still open|not an exchange file|not a (run|match) id/.test(e)) ?? errors[errors.length - 1] ?? `no arena ${spec.run}`);
  }
  if (typeof flags.line === "string") {
    const [run, line] = flags.line.split("/");
    const text = run && line ? (sessionCwds(t).map((c) => readLineOutput(c, run, line)).find((x) => x !== null) ?? null) : null;
    if (text === null) die(`no readable output for ${flags.line}`);
    if (flags.json) return void console.log(JSON.stringify({ key: t.key, run, line, text }));
    return void process.stdout.write(text);
  }
  const live = sessionLive(t.transcript, flags);
  const memo = new MarkMemo(marksFile(ROOT));
  const o = readOrchestration(t.transcript, sessionCwds(t), t.key, live, memo);
  memo.save();
  if (flags.json) return void console.log(JSON.stringify(o));
  for (const w of o.workflows) {
    const s = summarize(w);
    console.log(`workflow ${w.name} (${w.runId}) · ${w.status} · ${s.done}/${s.total} done${s.failed ? ` · ${s.failed} failed` : ""}${s.phase ? ` · ${s.phase}` : ""}`);
  }
  for (const b of o.brackets) {
    const alive = b.lines.filter((l) => l.status === "alive").length;
    console.log(`bracket ${b.run} · round ${b.round} · ${b.phase} · ${alive}/${b.lines.length} alive${b.champion ? ` · champion ${b.champion}` : ""}`);
  }
  for (const c of o.councils) console.log(`council ${c.name} · ${c.kind} · ${c.members.length} seats${c.open ? " · open" : ""}`);
  if (o.councilRunning) console.log(`council running: ${o.councilRunning.doing}`);
}

/**
 * `agent-nexus arena name|decide <run> <text> [--cwd DIR] [--force] [--json]`: the agent names the arena it
 * runs, at its start, and the decision, once the engine reports done. An empty text clears; a name the user
 * set stays unless --force.
 */
export function cmdArena(positional: string[], flags: Record<string, string | boolean>): void {
  const [verb, run, ...words] = positional;
  const field = verb === "name" ? "name" : verb === "decide" ? "decision" : null;
  if (!field || !run) die("usage: agent-nexus arena name|decide <run> <text> [--cwd DIR] [--force] [--json]");
  const cwd = typeof flags.cwd === "string" ? flags.cwd : process.cwd();
  const text = words.join(" ");
  const r = setRunName(cwd, run, field, text, "agent", flags.force === true);
  if (!r.ok) die(r.error);
  if (flags.json) return void console.log(JSON.stringify({ arena: run, [field]: text }));
  console.log(text ? `${run}: ${field} set` : `${run}: ${field} cleared`);
}
