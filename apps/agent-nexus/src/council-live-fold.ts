/**
 * The fold of an agent-config council `live.jsonl` into the table the board
 * draws, shared by the CLI (src/council-runs.ts `parseLive`) and the window's
 * history (gui/src/v3/board/CouncilBoard.tsx). Pure, no node: imports, so the
 * window can import it. The log is ordered and append-only (agent-config
 * docs/contracts/council-live-table.md), so the table after the first n lines is
 * the fold of those n lines alone.
 */

export type LiveSeatState = "waiting" | "thinking" | "answered" | "failed" | "skipped" | "absent";

export interface LiveSeat {
  id: string;
  member: string;
  model?: string;
  role?: string;
  brief?: string;
  state: LiveSeatState;
  /** How often this seat has been asked. */
  turn: number;
  headline?: string;
  error?: string;
  outputTokens?: number;
  latencyMs?: number;
  /** Why a declared seat could not sit. */
  absent?: string;
}

export type LiveStatus = "running" | "paused" | "stopping" | "completed" | "stopped" | "failed";

/** A council's live table (agent-config `live.jsonl`), as the board draws it. */
export interface CouncilLive {
  /** The live folder's name: the run's response stem or the debate's folder. */
  stem: string;
  subcommand: "run" | "debate";
  status: LiveStatus;
  seats: LiveSeat[];
  /** What the human said at the table, in order. */
  said: { text: string; at: string; before?: string }[];
  /** Remarks the council refused (its egress check); their text is not kept. */
  refused: number;
  /** The table's last moves, newest last, in words (English, for the CLI) and as a code with its params (for the window's languages). */
  feed: LiveFeedLine[];
  /** The highest turn any seat reached. */
  turn: number;
  startedAt?: string;
  finishedAt?: string;
  /** The inbox listens: the run is under way. */
  listening: boolean;
}

export type LiveEvent = Record<string, unknown>;

/**
 * What a feed line says, as a stable code the window translates. Params carry what
 * the log recorded (a seat's role, a turn, a headline, an error, a remark): those
 * stay as written and are never translated.
 */
export type LiveFeedCode =
  | "seat.thinking"
  | "seat.answered"
  | "seat.answeredPlain"
  | "seat.failed"
  | "seat.failedPlain"
  | "human.said"
  | "human.refused"
  | "run.paused"
  | "run.resumed"
  | "run.stopping.pauseLimit"
  | "run.stopping.you"
  | "run.finished.completed"
  | "run.finished.stopped"
  | "run.finished.failed";

export interface LiveFeedLine {
  at: string;
  /** English, as the CLI prints it; the window's fallback for a code it does not know. */
  text: string;
  kind: "seat" | "human" | "table";
  code: LiveFeedCode;
  params?: Record<string, string | number>;
}

/** What one remark may carry; agent-config cuts at the same length. */
export const SAY_MAX = 2000;
/** How many feed lines the live table keeps. */
export const FEED_KEEP = 40;
export const HEADLINE_MAX = 160;
export const ERROR_MAX = 300;

const obj = (v: unknown): LiveEvent => (v && typeof v === "object" && !Array.isArray(v) ? (v as LiveEvent) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The log's events in order: one per JSON line, CRLF or LF; a torn or broken line is skipped. Pure. */
export function parseLiveEvents(text: string): LiveEvent[] {
  const out: LiveEvent[] = [];
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(obj(JSON.parse(l)));
    } catch {
      // a torn tail or a cut head
    }
  }
  return out;
}

interface FeedStep extends LiveFeedLine {
  /** How many events the table has seen once this line exists. */
  n: number;
}

function fold(events: readonly LiveEvent[], stem: string, sessionLive: boolean, upTo: number): { live: CouncilLive; steps: FeedStep[] } | null {
  const lines = events.slice(0, Math.max(0, upTo));
  const head = lines.find((e) => e.type === "run.started");
  if (!head) return null;
  const seats = new Map<string, LiveSeat>();
  for (const raw of arr(head.seats).map(obj)) {
    const id = str(raw.id);
    if (!id) continue;
    const seat: LiveSeat = { id, member: str(raw.member) || id, state: str(raw.absent) ? "absent" : "waiting", turn: 0 };
    if (str(raw.model)) seat.model = str(raw.model);
    if (str(raw.role)) seat.role = str(raw.role);
    if (str(raw.brief)) seat.brief = str(raw.brief);
    if (str(raw.absent)) seat.absent = str(raw.absent);
    seats.set(id, seat);
  }
  const live: CouncilLive = { stem, subcommand: head.subcommand === "debate" ? "debate" : "run", status: "running", seats: [], said: [], refused: 0, feed: [], turn: 0, listening: false };
  if (str(head.at)) live.startedAt = str(head.at);
  const steps: FeedStep[] = [];
  let at = 0;
  const name = (id: string) => seats.get(id)?.role ?? id;
  const feed = (e: LiveEvent, text: string, kind: "seat" | "human" | "table", code: LiveFeedCode, params?: Record<string, string | number>) => {
    const line: LiveFeedLine = { at: str(e.at), text, kind, code, ...(params ? { params } : {}) };
    live.feed.push(line);
    steps.push({ ...line, n: at });
  };
  let paused = false;
  let stopping = false;
  for (const e of lines) {
    at++;
    const seat = seats.get(str(e.seat));
    switch (e.type) {
      case "seat.started":
        if (!seat) break;
        seat.state = "thinking";
        seat.turn = num(e.turn) ?? seat.turn + 1;
        live.turn = Math.max(live.turn, seat.turn);
        feed(e, `${name(seat.id)} is thinking (turn ${seat.turn})`, "seat", "seat.thinking", { seat: name(seat.id), turn: seat.turn });
        break;
      case "seat.finished":
        if (!seat) break;
        seat.state = e.ok === false ? "failed" : "answered";
        if (str(e.headline)) seat.headline = str(e.headline).slice(0, HEADLINE_MAX);
        else delete seat.headline;
        if (str(e.error)) seat.error = str(e.error).slice(0, ERROR_MAX);
        if (num(e.output_tokens) !== undefined) seat.outputTokens = num(e.output_tokens);
        if (num(e.latency_ms) !== undefined) seat.latencyMs = num(e.latency_ms);
        if (seat.state === "failed") {
          if (seat.error) feed(e, `${name(seat.id)} failed: ${seat.error}`, "seat", "seat.failed", { seat: name(seat.id), error: seat.error });
          else feed(e, `${name(seat.id)} failed: no answer`, "seat", "seat.failedPlain", { seat: name(seat.id) });
        } else if (seat.headline) feed(e, `${name(seat.id)}: ${seat.headline}`, "seat", "seat.answered", { seat: name(seat.id), headline: seat.headline });
        else feed(e, `${name(seat.id)}: answered`, "seat", "seat.answeredPlain", { seat: name(seat.id) });
        break;
      case "seat.skipped":
        if (seat) seat.state = "skipped";
        break;
      case "human.said":
        if (str(e.text)) {
          live.said.push({ text: str(e.text).slice(0, SAY_MAX), at: str(e.at), ...(str(e.before) ? { before: str(e.before) } : {}) });
          feed(e, `You: ${str(e.text).slice(0, 200)}`, "human", "human.said", { text: str(e.text).slice(0, 200) });
        }
        break;
      case "human.refused":
        live.refused++;
        feed(e, "A remark was refused by the council's secret check and not sent", "table", "human.refused");
        break;
      case "run.paused":
        paused = true;
        feed(e, "Hand raised — the table waits", "table", "run.paused");
        break;
      case "run.resumed":
        paused = false;
        feed(e, "The table goes on", "table", "run.resumed");
        break;
      case "run.stopping":
        stopping = true;
        if (e.by === "pause-limit") feed(e, "The pause ran out — the table stops", "table", "run.stopping.pauseLimit");
        else feed(e, "You stopped the table", "table", "run.stopping.you");
        break;
      case "run.finished":
        live.status = e.status === "completed" || e.status === "stopped" ? e.status : "failed";
        if (str(e.at)) live.finishedAt = str(e.at);
        feed(e, `The table ${live.status === "completed" ? "finished" : live.status}`, "table", `run.finished.${live.status as "completed" | "stopped" | "failed"}`);
        break;
    }
  }
  if (!live.finishedAt) {
    if (!sessionLive) live.status = "failed";
    else live.status = stopping ? "stopping" : paused ? "paused" : "running";
  }
  live.listening = live.status === "running" || live.status === "paused";
  live.seats = [...seats.values()];
  return { live, steps };
}

/**
 * The table after the first `upTo` events (all by default); null while those
 * hold no `run.started`. `feedKeep`: how many feed lines stay (the live table's
 * 40 by default; Infinity for history). `sessionLive`: the session that runs the
 * council still runs — an unfinished log from an ended session failed. Pure.
 */
export function foldLive(events: readonly LiveEvent[], stem: string, sessionLive: boolean, opts: { upTo?: number; feedKeep?: number } = {}): CouncilLive | null {
  const r = fold(events, stem, sessionLive, opts.upTo ?? events.length);
  if (!r) return null;
  const keep = opts.feedKeep ?? FEED_KEEP;
  if (Number.isFinite(keep)) r.live.feed = keep > 0 ? r.live.feed.slice(-keep) : [];
  return r.live;
}

/** Every feed line of the whole log, each with the number of events whose fold first shows it. Pure. */
export function liveHistorySteps(events: readonly LiveEvent[], stem: string): FeedStep[] {
  return fold(events, stem, true, events.length)?.steps ?? [];
}

const KEEP_MAX = 500;
const keepStr = (v: unknown, max = KEEP_MAX) => (typeof v === "string" ? v.slice(0, max) : undefined);

/**
 * One event with only the fields the fold reads, every string bounded the way
 * the table bounds it: what the CLI hands the window for history. Pure.
 */
export function boundLiveEvent(raw: LiveEvent): LiveEvent {
  const out: LiveEvent = {};
  const put = (k: string, v: unknown) => {
    if (v !== undefined) out[k] = v;
  };
  for (const k of ["type", "at", "seat", "before", "by", "status", "subcommand"]) put(k, keepStr(raw[k]));
  put("headline", keepStr(raw.headline, HEADLINE_MAX));
  put("error", keepStr(raw.error, ERROR_MAX));
  put("text", keepStr(raw.text, SAY_MAX));
  for (const k of ["turn", "output_tokens", "latency_ms"]) put(k, num(raw[k]));
  if (typeof raw.ok === "boolean") out.ok = raw.ok;
  if (Array.isArray(raw.seats))
    out.seats = raw.seats.slice(0, 64).map((s) => {
      const r = obj(s);
      const seat: LiveEvent = {};
      for (const k of ["id", "member", "model", "role", "absent"]) if (keepStr(r[k]) !== undefined) seat[k] = keepStr(r[k]);
      if (keepStr(r.brief, SAY_MAX) !== undefined) seat.brief = keepStr(r.brief, SAY_MAX);
      return seat;
    });
  return out;
}
