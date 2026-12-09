import type { QuietHours } from "../quiet-hours.js";
import type { VoiceCommand as EarCommand, VoiceEvent, VoiceLang } from "../protocol/voice.js";
import { spoken, type SpeechOutput } from "./speech-filter.js";
import { pickTarget } from "./target.js";

/** The result of the fixed grammar for one utterance (the shape `grammar.ts` returns). */
export type GrammarResult =
  | { kind: "status"; scope: "running" | "waiting" | "session"; session: string | null; callsModel: false }
  | { kind: "hush" }
  | { kind: "interrupt"; session: string | null; needsConfirm: true }
  | { kind: "start"; project: string; agent: string | null; prompt: string | null }
  | { kind: "conversation"; on: boolean }
  | { kind: "mute"; on: boolean }
  | { kind: "later" }
  | { kind: "dictation"; text: string }
  | { kind: "refused"; category: string; reason: string };

/** Everything that needs the grammar, the option matcher or the session list is injected, so this stays pure. */
export interface ConversationDeps {
  parse: (text: string, lang: VoiceLang) => GrammarResult;
  select: (spoken: string, lang: VoiceLang, options: string[]) => number | null;
  /** Resolves a spoken session name (null: none given) to one session; null when it is not exactly one. */
  resolveTarget: (spoken: string | null, session: string) => { key: string; name: string } | null;
  /** The sessions the window already lists, for a status answer (D5: no model, no new process). Absent: none known. */
  sessions?: () => readonly StatusSession[];
}

/** One session as a status answer reads it: what the window already shows, nothing fetched for it. */
export interface StatusSession {
  key: string;
  name: string;
  /** `waiting`: waits for the person (a question, an approval). */
  state: "working" | "waiting" | "idle";
  /** The session also waits for the person while it works (a question or approval beside a running turn). */
  needsYou?: boolean;
}

/** The session-line events this reducer reads; the rest of a session's lines are ignored. */
export type ConversationLine =
  | { t: "question.requested"; id: string; toolId?: string; questions: { question: string; options: string[]; multiSelect?: boolean }[] }
  | { t: "question.resolved"; id: string; answers?: Record<string, string> | null }
  | { t: "approval.requested"; id: string; tool: string; summary?: string }
  | { t: "approval.resolved"; id: string }
  | { t: "turn.end"; ok: boolean; durationMs?: number | null; costUsd?: number | null }
  /** A new turn started in that session (the timeline's `turn` event). */
  | { t: "turn"; id?: string }
  | { t: "error"; message: string };

/** What `agent-nexus voice start … --json` answers (`start.ts`), as far as the conversation reads it. */
export interface StartResult {
  status: "announced" | "question" | "refused" | "started" | "failed" | "pending";
  reason?: string;
  project?: { id: string; name: string };
  folder?: string;
  agent?: string;
  account?: string;
  token?: string;
  ask?: "project" | "agent" | "account";
  candidates?: { id: string; name: string }[];
  key?: string | null;
  replay?: boolean;
}

export type ConversationEvent =
  | { t: "mode"; session: string; name?: string; on: boolean; at: number }
  | { t: "line"; session: string; at: number; line: ConversationLine }
  | { t: "prose"; session: string; at: number; id: string; text: string }
  | { t: "screen.answered"; session: string; at: number; id: string }
  /** The app's answer to a `start` effect: the CLI's result, fed back with the effect's `rid`. */
  | { t: "start.result"; session: string; at: number; rid: string; result: StartResult }
  /** The session's chat closed or its bridge restarted: everything the reducer keeps for it goes. */
  | { t: "session.gone"; session: string; at: number }
  /** The owner opens the mic by key; it only does anything inside conversation mode. */
  | { t: "key.open"; at: number; session?: string }
  | { t: "ear"; at: number; ev: VoiceEvent }
  | { t: "lock"; at: number }
  | { t: "sleep"; at: number }
  | { t: "tick"; at: number };

export type Effect =
  | { kind: "ear"; cmd: EarCommand }
  /** `params`: what the window shows beside the code (names a speaker leaves out). */
  | { kind: "note"; session: string | null; level: "info" | "refused"; code: string; text: string; params?: Record<string, string> }
  | { kind: "answer"; session: string; questionId: string; question: string; index: number; option: string }
  | { kind: "interrupt"; session: string }
  | { kind: "dictation"; session: string; text: string }
  /**
   * Runs `voice start`; `confirm: null` only asks for an announcement, a token starts what that announcement named.
   * `rid` is unique per request; the app hands it back on the `start.result` it produces.
   */
  | { kind: "start"; session: string; rid: string; project: string; agent: string | null; prompt: string; confirm: string | null }
  /** Only the mute command is carried out outside the reducer: it belongs to the ear. */
  | { kind: "command"; session: string; command: Extract<GrammarResult, { kind: "mute" }> };

export interface ConversationConfig {
  lang: VoiceLang;
  quiet: QuietHours | null;
  output: SpeechOutput;
  /** Delayed self-opening of the mic after an announcement; off until the owner decides (OQ-V6). */
  autoOpen: boolean;
  idleMs: number;
  openDelayMs: number;
  windowMs: number;
  confirmMs: number;
  echoMs: number;
  echoThreshold: number;
}

export interface OpenQuestion {
  id: string;
  question: string;
  options: string[];
  /** Parsed from assistant text: no question id waits on the agent side, so a pick is only dictated (D4). */
  prose: boolean;
}

export interface SessionVoice {
  on: boolean;
  name: string;
  lastExchange: number;
  announced: string[];
  settled: string[];
  open: OpenQuestion[];
  approvals: string[];
  /** `heard` turns true only on the `voice.said` of `sayId` without an OS-voice error; before that a yes confirms nothing. */
  pendingInterrupt: { key: string; name: string; until: number; heard: boolean; sayId: string } | null;
  /** The start this session asked the CLI to announce, by its request id; a result for any other id is not confirmable. */
  askedStart: { rid: string; project: string; agent: string | null; prompt: string } | null;
  /** Set only by a spoken `announced` result; the only source of a start effect that carries a token. */
  pendingStart: { project: string; agent: string | null; prompt: string; token: string; until: number; heard: boolean; sayId: string } | null;
}

type SpeechKind = "question" | "confirm" | "info";

export interface ConversationState {
  config: ConversationConfig;
  sessions: Record<string, SessionVoice>;
  /** The last sentence id of each announcement still being spoken. */
  speaking: Record<string, { session: string; kind: SpeechKind; questionId: string | null; lines: string[]; failed: boolean }>;
  /** The ear reported an OS-voice failure; it belongs to the next `voice.said` (the ear sends them in that order). */
  voiceError: boolean;
  openAt: { session: string; at: number; questionId: string | null } | null;
  window: { session: string; closesAt: number; questionId: string | null } | null;
  /** A window that closed on time: the final its `stop` produces still belongs to it, and only that one. */
  closing: { session: string; questionId: string | null; until: number } | null;
  focus: string | null;
  lastSpoken: { text: string; until: number } | null;
  seq: number;
}

export function initialConversation(config: Partial<ConversationConfig> = {}): ConversationState {
  return {
    config: {
      lang: "en",
      quiet: null,
      output: "speaker",
      autoOpen: false,
      idleMs: 600_000,
      openDelayMs: 1000,
      windowMs: 8000,
      confirmMs: 15_000,
      echoMs: 20_000,
      echoThreshold: 0.6,
      ...config,
    },
    sessions: {},
    speaking: {},
    voiceError: false,
    openAt: null,
    window: null,
    closing: null,
    focus: null,
    lastSpoken: null,
    seq: 0,
  };
}

const TEXT = {
  en: {
    question: (name: string, q: string) => `Question in ${name}: ${q}`,
    option: (n: number, o: string) => `${n}: ${o}`,
    screenOnly: "Answer this one on the screen.",
    approval: (name: string, tool: string) => `Approval needed in ${name} for ${tool}. That is only possible on the screen or with a key.`,
    approvalRefused: "Approvals cannot be given by voice. Use the screen or a key.",
    done: (name: string) => `${name} is done.`,
    failed: (name: string) => `${name} failed.`,
    confirm: (name: string) => `Stop ${name}? Say yes to confirm.`,
    noTarget: "I could not tell which session to stop. Say its name.",
    cancelled: "Stop cancelled.",
    settled: "That question is no longer open, so the answer was not used.",
    modeOn: "Conversation mode is on.",
    modeOff: "Conversation mode is off.",
    idle: "Conversation mode ended after a quiet while.",
    locked: "Conversation mode ended because the screen locked or the computer slept.",
    startNoPrompt: "To start a session, also say what it should do.",
    startAnnounce: (agent: string, project: string, folder: string, account: string) =>
      `Start ${agent} in ${project}, folder ${folder}, account ${account}? Say yes to start.`,
    startCancelled: "Start cancelled.",
    startAsk: { project: "Which project", agent: "Which agent", account: "Which account" },
    or: "or",
    startStarted: (project: string | null) => (project ? `Started ${project}.` : "Started."),
    startReplay: "Already started.",
    startFailed: "Could not start the session. The start failed.",
    startRefused: "Could not start that session. The reason is on the screen.",
    startPending: "Still starting.",
    statusCounts: (running: number, waiting: number) =>
      `${running === 0 ? "No session is running" : running === 1 ? "One session is running" : `${running} sessions are running`}, ${
        waiting === 0 ? "none is waiting for you" : waiting === 1 ? "one is waiting for you" : `${waiting} are waiting for you`
      }.`,
    statusWaiting: (waiting: number) =>
      waiting === 0 ? "No session is waiting for you." : waiting === 1 ? "One session is waiting for you." : `${waiting} sessions are waiting for you.`,
    statusNames: (running: string, waiting: string) => `Running: ${running}. Waiting for you: ${waiting}.`,
    none: "none",
    statusState: { working: "is working", waiting: "is waiting for you", idle: "is idle", both: "is working and is waiting for you" },
    statusOne: (state: string) => `That session ${state}.`,
    statusNamed: (name: string, state: string) => `${name} ${state}.`,
    statusUnknown: "I don't know a session by that name.",
    statusWhich: (n: number) => `${n} sessions match that name. Ask again with the whole question and its full name. The names are on the screen.`,
    statusWhichNamed: (list: string) => `Which one: ${list}? Ask again with the whole question and its full name.`,
    laterKept: "Okay, later. The question stays on the screen.",
    laterNone: "No question here waits for a spoken answer.",
  },
  de: {
    question: (name: string, q: string) => `Frage in ${name}: ${q}`,
    option: (n: number, o: string) => `${n}: ${o}`,
    screenOnly: "Beantworte diese am Bildschirm.",
    approval: (name: string, tool: string) => `Freigabe nötig in ${name} für ${tool}. Das geht nur am Bildschirm oder mit einer Taste.`,
    approvalRefused: "Freigaben gehen nicht per Sprache. Nimm den Bildschirm oder eine Taste.",
    done: (name: string) => `${name} ist fertig.`,
    failed: (name: string) => `${name} ist fehlgeschlagen.`,
    confirm: (name: string) => `${name} abbrechen? Sag ja zur Bestätigung.`,
    noTarget: "Ich weiß nicht, welche Sitzung. Nenn ihren Namen.",
    cancelled: "Abbruch zurückgenommen.",
    settled: "Diese Frage ist nicht mehr offen, die Antwort wurde nicht verwendet.",
    modeOn: "Gesprächsmodus ist an.",
    modeOff: "Gesprächsmodus ist aus.",
    idle: "Gesprächsmodus nach einer ruhigen Weile beendet.",
    locked: "Gesprächsmodus beendet, weil der Bildschirm gesperrt wurde oder der Rechner schlief.",
    startNoPrompt: "Für den Start einer Sitzung sag auch, was sie tun soll.",
    startAnnounce: (agent: string, project: string, folder: string, account: string) =>
      `${agent} in ${project} starten, Ordner ${folder}, Konto ${account}? Sag ja zum Starten.`,
    startCancelled: "Start abgebrochen.",
    startAsk: { project: "Welches Projekt", agent: "Welcher Agent", account: "Welches Konto" },
    or: "oder",
    startStarted: (project: string | null) => (project ? `${project} gestartet.` : "Gestartet."),
    startReplay: "Schon gestartet.",
    startFailed: "Die Sitzung konnte nicht starten. Der Start ist fehlgeschlagen.",
    startRefused: "Diese Sitzung konnte ich nicht starten. Den Grund siehst du am Bildschirm.",
    startPending: "Startet noch.",
    statusCounts: (running: number, waiting: number) =>
      `${running === 0 ? "Keine Sitzung läuft" : running === 1 ? "Eine Sitzung läuft" : `${running} Sitzungen laufen`}, ${
        waiting === 0 ? "keine wartet auf dich" : waiting === 1 ? "eine wartet auf dich" : `${waiting} warten auf dich`
      }.`,
    statusWaiting: (waiting: number) =>
      waiting === 0 ? "Keine Sitzung wartet auf dich." : waiting === 1 ? "Eine Sitzung wartet auf dich." : `${waiting} Sitzungen warten auf dich.`,
    statusNames: (running: string, waiting: string) => `Läuft: ${running}. Wartet auf dich: ${waiting}.`,
    none: "keine",
    statusState: { working: "arbeitet", waiting: "wartet auf dich", idle: "ist ruhig", both: "arbeitet und wartet auf dich" },
    statusOne: (state: string) => `Diese Sitzung ${state}.`,
    statusNamed: (name: string, state: string) => `${name} ${state}.`,
    statusUnknown: "Eine Sitzung mit diesem Namen kenne ich nicht.",
    statusWhich: (n: number) => `${n} Sitzungen passen zu dem Namen. Frag noch einmal mit der ganzen Frage und dem vollen Namen. Die Namen stehen am Bildschirm.`,
    statusWhichNamed: (list: string) => `Welche: ${list}? Frag noch einmal mit der ganzen Frage und dem vollen Namen.`,
    laterKept: "Gut, später. Die Frage bleibt am Bildschirm.",
    laterNone: "Hier wartet keine Frage auf eine gesprochene Antwort.",
  },
} as const;

const APPROVAL_WORDS = new Set([
  "erlauben", "erlaube", "erlaubt", "genehmigen", "genehmige", "freigeben", "gib", "immer", "ja", "nein", "ablehnen", "verweigern", "okay", "ok",
  "allow", "approve", "always", "yes", "no", "deny", "reject", "yep", "nope", "go", "ahead",
]);
const YES_WORDS = new Set(["ja", "yes", "yep", "bestatige", "confirm", "genau", "jawohl"]);
// After norm(): diacritics are gone, so "nö" arrives as "no".
const NO_WORDS = new Set([
  "no", "nope", "nah", "not", "don't", "dont", "never", "stop", "cancel", "abort", "wait",
  "nein", "nicht", "kein", "keine", "keinen", "keiner", "nee", "ne", "noe", "nie", "niemals", "stopp", "abbrechen", "abbruch", "halt", "warte",
]);

function norm(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9']+/g, " ")
    .split(" ")
    .filter(Boolean);
}

function similar(heard: string, said: string): number {
  const a = norm(heard);
  const b = norm(said);
  if (!a.length || !b.length) return 0;
  const bag = new Map<string, number>();
  for (const w of b) bag.set(w, (bag.get(w) ?? 0) + 1);
  let hit = 0;
  for (const w of a) {
    const n = bag.get(w) ?? 0;
    if (n > 0) {
      hit++;
      bag.set(w, n - 1);
    }
  }
  const dice = (2 * hit) / (a.length + b.length);
  const contained = a.length >= 4 ? hit / a.length : 0;
  return contained >= 0.8 ? Math.max(dice, contained) : dice;
}

const note = (session: string | null, level: "info" | "refused", code: string, text: string, params?: Record<string, string>): Effect =>
  params ? { kind: "note", session, level, code, text, params } : { kind: "note", session, level, code, text };

interface Ctx {
  s: ConversationState;
  out: Effect[];
  deps: ConversationDeps;
}

function session(c: Ctx, key: string): SessionVoice | null {
  const v = c.s.sessions[key];
  return v?.on ? v : null;
}

function patch(c: Ctx, key: string, p: Partial<SessionVoice>): void {
  const cur = c.s.sessions[key];
  if (cur) c.s = { ...c.s, sessions: { ...c.s.sessions, [key]: { ...cur, ...p } } };
}

/** Queues an announcement; returns the id of its last line, or null when nothing may be said. */
function say(c: Ctx, key: string, kind: SpeechKind, text: string, at: number, questionId: string | null = null): string | null {
  const lines = spoken(text, { quiet: c.s.config.quiet, now: new Date(at), output: c.s.config.output, lang: c.s.config.lang });
  if (!lines.length) return null;
  let seq = c.s.seq;
  const ids: string[] = [];
  for (const line of lines) {
    const id = `c${++seq}`;
    ids.push(id);
    c.out.push({ kind: "ear", cmd: { cmd: "say", id, text: line } });
  }
  const last = ids.at(-1)!;
  c.s = {
    ...c.s,
    seq,
    speaking: { ...c.s.speaking, [last]: { session: key, kind, questionId, lines: ids, failed: false } },
    lastSpoken: { text: lines.join(" "), until: Number.MAX_SAFE_INTEGER },
  };
  patch(c, key, { lastExchange: at });
  return last;
}

/** How many announced and settled ids a session keeps: enough to dedup every recent one, bounded for a long session. */
export const REMEMBERED_IDS = 256;

function remember(list: string[], id: string): string[] {
  if (list.includes(id)) return list;
  const next = [...list, id];
  return next.length > REMEMBERED_IDS ? next.slice(next.length - REMEMBERED_IDS) : next;
}

/**
 * Stops all speech. The ear cancels every queued sentence and still reports each as `voice.said`, so none of
 * them counts as heard: they leave `speaking`, and a confirmation whose announcement was among them is dropped,
 * so that late `said` arms nothing and opens nothing. A confirmation already heard stays.
 */
function hush(c: Ctx, at: number): void {
  c.out.push({ kind: "ear", cmd: { cmd: "hush" } });
  const cut = new Set(Object.keys(c.s.speaking));
  c.s = { ...c.s, speaking: {}, lastSpoken: c.s.lastSpoken ? { ...c.s.lastSpoken, until: Math.min(c.s.lastSpoken.until, at + c.s.config.echoMs) } : null };
  const t = TEXT[c.s.config.lang];
  for (const [key, v] of Object.entries(c.s.sessions)) {
    if (v.pendingInterrupt && cut.has(v.pendingInterrupt.sayId)) {
      patch(c, key, { pendingInterrupt: null });
      c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
    }
    if (v.pendingStart && cut.has(v.pendingStart.sayId)) {
      patch(c, key, { pendingStart: null });
      c.out.push(note(key, "info", "start.cancelled", t.startCancelled));
    }
  }
}

/** Stops an announcement whose confirmation was dropped, so its `said` arms and opens nothing. */
function dropSpeech(c: Ctx, sayId: string, at: number): void {
  if (c.s.speaking[sayId]) hush(c, at);
}

function closeListening(c: Ctx, why: "window" | "all"): void {
  if (c.s.window) c.out.push({ kind: "ear", cmd: { cmd: "stop" } });
  c.s = { ...c.s, window: null, openAt: why === "all" ? null : c.s.openAt };
}

function endMode(c: Ctx, key: string, code: string, text: string, at: number): void {
  const v = c.s.sessions[key];
  if (!v?.on) return;
  // An open agent question stays open while the mode is off; it is announced again when the mode returns.
  patch(c, key, { on: false, open: v.open.filter((q) => !q.prose), approvals: [], pendingInterrupt: null, askedStart: null, pendingStart: null });
  if (c.s.window?.session === key) closeListening(c, "all");
  if (c.s.openAt?.session === key) c.s = { ...c.s, openAt: null };
  if (Object.values(c.s.speaking).some((m) => m.session === key)) hush(c, at);
  if (c.s.focus === key) c.s = { ...c.s, focus: null };
  c.out.push(note(key, "info", code, text));
}

function parseProse(text: string): { question: string; options: string[] } {
  const options: string[] = [];
  const rest: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (fence === null) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const m = /^\s*\d{1,2}[.)]\s+(.+?)\s*$/.exec(line);
    if (m) options.push(m[1]!);
    else if (!/^\s*(?:\*\*)?(?:Empfehlung|Recommendation)(?:\*\*)?\s*:/i.test(line)) rest.push(line);
  }
  const paragraphs = rest.join("\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return { question: paragraphs.join(" ").slice(0, 600), options };
}

/** A prose question worth announcing: only text with at least two numbered option lines. */
export function proseQuestion(text: string): { question: string; options: string[] } | null {
  const parsed = parseProse(text);
  return parsed.options.length >= 2 && parsed.question ? parsed : null;
}

function announceQuestion(c: Ctx, key: string, id: string, at: number, question: string, options: string[], answerable: boolean, prose: boolean): void {
  const v = session(c, key);
  if (!v || v.announced.includes(id)) return;
  patch(c, key, { announced: remember(v.announced, id) });
  if (v.settled.includes(id)) return;
  if (answerable) {
    patch(c, key, { open: [...v.open, { id, question, options, prose }] });
    speakQuestion(c, key, at, { id, question, options, prose });
  } else {
    const t = TEXT[c.s.config.lang];
    c.s = { ...c.s, focus: key };
    say(c, key, "info", [t.question(v.name, question), t.screenOnly].join(". ").replace(/\.\./g, "."), at);
  }
}

function speakQuestion(c: Ctx, key: string, at: number, q: OpenQuestion): void {
  const v = c.s.sessions[key];
  if (!v) return;
  const t = TEXT[c.s.config.lang];
  const parts = [t.question(v.name, q.question)];
  q.options.forEach((o, i) => parts.push(t.option(i + 1, o)));
  c.s = { ...c.s, focus: key };
  say(c, key, "question", parts.join(". ").replace(/\.\./g, "."), at, q.id);
}

/** A confirmation names a turn; once that session's turn ends or another starts, a yes must not stop anything. */
function dropInterruptsFor(c: Ctx, target: string, at: number): void {
  const t = TEXT[c.s.config.lang];
  for (const [key, v] of Object.entries(c.s.sessions)) {
    const p = v.pendingInterrupt;
    if (!p || p.key !== target) continue;
    patch(c, key, { pendingInterrupt: null });
    dropSpeech(c, p.sayId, at);
    c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
  }
}

function settle(c: Ctx, key: string, id: string, at: number): void {
  const v = c.s.sessions[key];
  if (!v) return;
  const spokenNow = Object.entries(c.s.speaking).find(([, m]) => m.session === key && m.questionId === id);
  patch(c, key, { settled: remember(v.settled, id), open: v.open.filter((q) => q.id !== id), approvals: v.approvals.filter((a) => a !== id) });
  if (c.s.openAt?.session === key && c.s.openAt.questionId === id) c.s = { ...c.s, openAt: null };
  if (spokenNow) hush(c, at);
}

function onLine(c: Ctx, key: string, at: number, line: ConversationLine): void {
  if (line.t === "turn.end" || line.t === "turn") dropInterruptsFor(c, key, at);
  const v = c.s.sessions[key];
  if (!v) return;
  if (line.t === "question.resolved") {
    settle(c, key, line.id, at);
    return;
  }
  if (line.t === "approval.resolved") {
    patch(c, key, { approvals: v.approvals.filter((a) => a !== line.id) });
    return;
  }
  if (!v.on) return;
  const t = TEXT[c.s.config.lang];
  if (line.t === "question.requested") {
    const q = line.questions[0];
    if (!q) return;
    const answerable = line.questions.length === 1 && !q.multiSelect && q.options.length > 0;
    announceQuestion(c, key, line.id, at, q.question, q.options, answerable, false);
  } else if (line.t === "approval.requested") {
    if (v.approvals.includes(line.id) || v.announced.includes(line.id)) return;
    patch(c, key, { approvals: [...v.approvals, line.id], announced: remember(v.announced, line.id) });
    say(c, key, "info", t.approval(v.name, line.tool), at);
  } else if (line.t === "turn.end") {
    say(c, key, "info", line.ok ? t.done(v.name) : t.failed(v.name), at);
  }
}

function openWindow(c: Ctx, key: string, at: number, questionId: string | null): void {
  if (c.s.window) return;
  c.out.push({ kind: "ear", cmd: { cmd: "listen", lang: c.s.config.lang } });
  c.s = { ...c.s, window: { session: key, closesAt: at + c.s.config.windowMs, questionId }, openAt: null };
}

/** A request id for a `start` effect, unique within this state (the same counter as the sentence ids). */
function nextRid(c: Ctx): string {
  const seq = c.s.seq + 1;
  c.s = { ...c.s, seq };
  return `r${seq}`;
}

function onFinal(c: Ctx, at: number, text: string): void {
  const closing = c.s.closing && at <= c.s.closing.until ? c.s.closing : null;
  c.s = { ...c.s, closing: null };
  // Only a window binds a final to a question; outside one, words are never an answer.
  const heard = c.s.window ?? closing;
  const key = heard?.session ?? c.s.openAt?.session ?? c.s.focus;
  const bound = heard?.questionId ?? null;
  const v = key ? session(c, key) : null;
  if (!key || !v || !text.trim()) return;
  closeListening(c, "all");
  const echo = c.s.lastSpoken;
  if (echo && at <= echo.until && similar(text, echo.text) >= c.s.config.echoThreshold) return;
  patch(c, key, { lastExchange: at });
  const t = TEXT[c.s.config.lang];
  const lang = c.s.config.lang;

  if (v.pendingInterrupt) {
    const pending = v.pendingInterrupt;
    patch(c, key, { pendingInterrupt: null });
    // Words said before the confirmation was heard are not an answer to it.
    if (pending.heard && isYes(text, at, pending.until)) {
      c.out.push({ kind: "interrupt", session: pending.key });
    } else {
      dropSpeech(c, pending.sayId, at);
      c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
    }
    return;
  }

  if (v.pendingStart) {
    const pending = v.pendingStart;
    patch(c, key, { pendingStart: null });
    if (pending.heard && isYes(text, at, pending.until)) {
      c.out.push({ kind: "start", session: key, rid: nextRid(c), project: pending.project, agent: pending.agent, prompt: pending.prompt, confirm: pending.token });
    } else {
      dropSpeech(c, pending.sayId, at);
      c.out.push(note(key, "info", "start.cancelled", t.startCancelled));
      say(c, key, "info", t.startCancelled, at);
    }
    return;
  }

  const cmd = c.deps.parse(text, lang);
  switch (cmd.kind) {
    case "hush":
      hush(c, at);
      c.s = { ...c.s, openAt: null };
      return;
    case "interrupt": {
      const target = c.deps.resolveTarget(cmd.session, key);
      if (!target) {
        c.out.push(note(key, "refused", "interrupt.no_target", t.noTarget));
        say(c, key, "info", t.noTarget, at);
        return;
      }
      const sayId = say(c, key, "confirm", t.confirm(target.name), at);
      // A confirmation nobody can hear (quiet hours) is no confirmation.
      if (!sayId) {
        c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
        return;
      }
      patch(c, key, { pendingInterrupt: { key: target.key, name: target.name, until: at + c.s.config.confirmMs, heard: false, sayId } });
      return;
    }
    case "conversation":
      if (!cmd.on) endMode(c, key, "mode.off", t.modeOff, at);
      return;
    case "refused":
      c.out.push(note(key, "refused", `refused.${cmd.category}`, cmd.reason));
      say(c, key, "info", cmd.reason, at);
      return;
    case "start": {
      const prompt = cmd.prompt?.trim() ?? "";
      if (!prompt) {
        c.out.push(note(key, "refused", "start.no_prompt", t.startNoPrompt));
        say(c, key, "info", t.startNoPrompt, at);
        return;
      }
      const rid = nextRid(c);
      patch(c, key, { askedStart: { rid, project: cmd.project, agent: cmd.agent, prompt } });
      c.out.push({ kind: "start", session: key, rid, project: cmd.project, agent: cmd.agent, prompt, confirm: null });
      return;
    }
    case "status":
      answerStatus(c, key, at, cmd.scope, cmd.session);
      return;
    case "later":
      later(c, key, at, bound);
      return;
    case "mute":
      c.out.push({ kind: "command", session: key, command: cmd });
      return;
    case "dictation":
      break;
  }

  const id = bound;
  if (id !== null) {
    const q = v.open.find((x) => x.id === id);
    if (!q) {
      c.out.push(note(key, "refused", "answer.settled", t.settled));
      return;
    }
    const index = c.deps.select(text, lang, q.options);
    if (index !== null && index >= 0 && index < q.options.length) {
      // A prose question has no question id on the agent side: the pick goes into the composer, never sent (D4).
      if (q.prose) c.out.push({ kind: "dictation", session: key, text: q.options[index]! });
      else c.out.push({ kind: "answer", session: key, questionId: id, question: q.question, index, option: q.options[index]! });
      settle(c, key, id, at);
      return;
    }
  }
  const words = norm(text);
  if (v.approvals.length && words.length <= 4 && words.some((w) => APPROVAL_WORDS.has(w))) {
    c.out.push(note(key, "refused", "approval.screen_only", t.approvalRefused));
    say(c, key, "info", t.approvalRefused, at);
    return;
  }
  c.out.push({ kind: "dictation", session: key, text: cmd.text });
}

/**
 * A status question (D5, AC9): answered from the sessions the window already lists, never a model, never a turn,
 * never a send. On a speaker only numbers and states are spoken (D11); the names go to the window as a note.
 * It speaks as information only, so it never opens the mic.
 */
function answerStatus(c: Ctx, key: string, at: number, scope: "running" | "waiting" | "session", name: string | null): void {
  const t = TEXT[c.s.config.lang];
  const ears = c.s.config.output === "headphones";
  const list = c.deps.sessions?.() ?? [];
  const names = (xs: readonly StatusSession[]) => xs.map((x) => x.name).join(", ");
  if (scope === "session" && name !== null) {
    const pick = pickTarget(name, { sessions: list.map((x) => ({ key: x.key, name: x.name, project: "", waiting: x.state === "waiting" || x.needsYou === true })) });
    if ("target" in pick) {
      const hit = list.find((x) => x.key === pick.target)!;
      const both = hit.state === "working" && hit.needsYou === true;
      const state = t.statusState[both ? "both" : hit.state];
      c.out.push(note(key, "info", "status.session", t.statusNamed(hit.name, state), { name: hit.name, state: both ? "both" : hit.state }));
      say(c, key, "info", ears ? t.statusNamed(hit.name, state) : t.statusOne(state), at);
      return;
    }
    if ("ask" in pick) {
      const hits = pick.ask.map((k) => list.find((x) => x.key === k)!);
      const spokenList = hits.length > 1 ? `${names(hits.slice(0, -1))} ${t.or} ${hits.at(-1)!.name}` : names(hits);
      c.out.push(note(key, "info", "status.ambiguous", t.statusWhichNamed(spokenList), { names: names(hits) }));
      say(c, key, "info", ears ? t.statusWhichNamed(spokenList) : t.statusWhich(hits.length), at);
      return;
    }
    c.out.push(note(key, "info", "status.unknown", t.statusUnknown, { name }));
    say(c, key, "info", t.statusUnknown, at);
    return;
  }
  const running = list.filter((x) => x.state === "working");
  const waiting = list.filter((x) => x.state === "waiting" || x.needsYou === true);
  const detail = t.statusNames(names(running) || t.none, names(waiting) || t.none);
  c.out.push(note(key, "info", "status.summary", detail, { running: names(running), waiting: names(waiting) }));
  const counts = scope === "waiting" ? t.statusWaiting(waiting.length) : t.statusCounts(running.length, waiting.length);
  say(c, key, "info", ears ? `${counts} ${detail}` : counts, at);
}

/**
 * "Later": the open question is set aside here only. It is not answered and nothing reaches the agent or the CLI;
 * it stays on screen, is not announced again, and the follow-up window is closed.
 */
function later(c: Ctx, key: string, at: number, bound: string | null): void {
  const t = TEXT[c.s.config.lang];
  const v = c.s.sessions[key]!;
  // A transcript bound to a question that is gone is not "the last open one": it is settled, and nothing else is touched.
  const q = bound === null ? v.open.at(-1) : v.open.find((x) => x.id === bound);
  c.s = { ...c.s, openAt: null };
  if (!q && bound !== null) {
    c.out.push(note(key, "refused", "answer.settled", t.settled));
    return;
  }
  if (!q) {
    c.out.push(note(key, "info", "later.none", t.laterNone));
    say(c, key, "info", t.laterNone, at);
    return;
  }
  settle(c, key, q.id, at);
  c.out.push(note(key, "info", "later.kept", t.laterKept));
  say(c, key, "info", t.laterKept, at);
}

function isYes(text: string, at: number, until: number): boolean {
  const words = norm(text);
  return at <= until && words.length <= 3 && words.some((w) => YES_WORDS.has(w)) && !words.some((w) => NO_WORDS.has(w));
}

function onStartResult(c: Ctx, key: string, at: number, rid: string, r: StartResult): void {
  const t = TEXT[c.s.config.lang];
  const v = session(c, key);
  if (!v) {
    // Outside the mode nothing is spoken and nothing waits; only the outcome of a start is kept.
    if (r.status === "started") c.out.push(note(key, "info", "start.started", r.project?.name ?? r.key ?? ""));
    else if (r.status === "failed") c.out.push(note(key, "refused", "start.failed", r.reason ?? ""));
    return;
  }
  // Only the result of the request this session is waiting for touches its start slots; another request's
  // result (an earlier start, a confirmed one) is told, never paired with what is waiting now.
  const asked = v.askedStart?.rid === rid ? v.askedStart : null;
  if (asked) patch(c, key, { askedStart: null, pendingStart: null });
  switch (r.status) {
    case "announced": {
      const text = t.startAnnounce(r.agent ?? "", r.project?.name ?? "", r.folder ?? "", r.account ?? "");
      c.out.push(note(key, "info", "start.announced", text));
      // Confirmable only when this session asked for it, a token came back, and the person heard it.
      if (!asked || !r.token) return;
      const sayId = say(c, key, "confirm", text, at);
      if (!sayId) return;
      // Armed only by the `voice.said` of its last line (onSaid); until then a yes confirms nothing.
      patch(c, key, { pendingStart: { project: asked.project, agent: asked.agent, prompt: asked.prompt, token: r.token, until: at + c.s.config.confirmMs, heard: false, sayId } });
      return;
    }
    case "question": {
      const names = (r.candidates ?? []).map((x) => x.name);
      const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} ${t.or} ${names.at(-1)}` : (names[0] ?? "");
      const text = `${t.startAsk[r.ask ?? "project"]}: ${list}?`;
      c.out.push(note(key, "info", "start.question", text));
      say(c, key, "info", text, at);
      return;
    }
    case "started": {
      const text = r.replay ? t.startReplay : t.startStarted(r.project?.name ?? null);
      c.out.push(note(key, "info", "start.started", text));
      say(c, key, "info", text, at);
      return;
    }
    case "failed":
      c.out.push(note(key, "refused", "start.failed", r.reason ?? ""));
      say(c, key, "info", t.startFailed, at);
      return;
    case "refused":
      c.out.push(note(key, "refused", "start.refused", r.reason ?? ""));
      say(c, key, "info", t.startRefused, at);
      return;
    case "pending":
      c.out.push(note(key, "info", "start.pending", r.reason ?? t.startPending));
      say(c, key, "info", t.startPending, at);
      return;
  }
}

function onVoiceError(c: Ctx, code: string, message: string): void {
  if (code === "no_device" && message.startsWith("OS voice")) c.s = { ...c.s, voiceError: true };
}

function onSaid(c: Ctx, at: number, id: string): void {
  const failedNow = c.s.voiceError;
  c.s = { ...c.s, voiceError: false };
  const found = Object.entries(c.s.speaking).find(([, x]) => x.lines.includes(id));
  if (!found) return;
  const [last, entry] = found;
  const m = failedNow && !entry.failed ? { ...entry, failed: true } : entry;
  const speaking = { ...c.s.speaking };
  if (id !== last) {
    speaking[last] = m;
    c.s = { ...c.s, speaking };
    return;
  }
  delete speaking[id];
  c.s = { ...c.s, speaking };
  if (c.s.lastSpoken && Object.keys(speaking).length === 0) c.s = { ...c.s, lastSpoken: { ...c.s.lastSpoken, until: at + c.s.config.echoMs } };
  const v = session(c, m.session);
  if (!v) return;
  const t = TEXT[c.s.config.lang];
  let armed = false;
  if (v.pendingStart?.sayId === id) {
    if (m.failed) {
      patch(c, m.session, { pendingStart: null });
      c.out.push(note(m.session, "info", "start.cancelled", t.startCancelled));
    } else {
      patch(c, m.session, { pendingStart: { ...v.pendingStart, heard: true, until: at + c.s.config.confirmMs } });
      armed = true;
    }
  }
  if (v.pendingInterrupt?.sayId === id) {
    if (m.failed) {
      patch(c, m.session, { pendingInterrupt: null });
      c.out.push(note(m.session, "info", "interrupt.cancelled", t.cancelled));
    } else {
      patch(c, m.session, { pendingInterrupt: { ...v.pendingInterrupt, heard: true, until: at + c.s.config.confirmMs } });
      armed = true;
    }
  }
  // Speech that failed was not heard: it opens no follow-up window.
  if (m.failed) return;
  const opens = (m.kind === "confirm" && armed) || (m.kind === "question" && c.s.config.autoOpen);
  if (opens && !c.s.window) c.s = { ...c.s, openAt: { session: m.session, at: at + c.s.config.openDelayMs, questionId: m.questionId } };
}

function onTick(c: Ctx, at: number): void {
  const o = c.s.openAt;
  if (o && at >= o.at) {
    if (session(c, o.session) && !c.s.window) openWindow(c, o.session, at, o.questionId);
    else c.s = { ...c.s, openAt: null };
  }
  const w = c.s.window;
  if (w && at >= w.closesAt) {
    closeListening(c, "window");
    c.s = { ...c.s, closing: { session: w.session, questionId: w.questionId, until: at + c.s.config.windowMs } };
  }
  const t = TEXT[c.s.config.lang];
  for (const [key, v] of Object.entries(c.s.sessions)) {
    if (!v.on) continue;
    if (v.pendingInterrupt && at > v.pendingInterrupt.until) {
      patch(c, key, { pendingInterrupt: null });
      c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
    }
    if (v.pendingStart && at > v.pendingStart.until) {
      patch(c, key, { pendingStart: null });
      c.out.push(note(key, "info", "start.cancelled", t.startCancelled));
    }
    if (at - v.lastExchange >= c.s.config.idleMs) endMode(c, key, "mode.idle", t.idle, at);
  }
}

/**
 * A session whose chat closed or whose bridge restarted: everything kept for it goes, so a question cached from a
 * dead bridge is never announced again. Its speech is hushed, a window listening for it is cancelled (no final),
 * and a confirmation elsewhere that names it is dropped.
 */
function forget(c: Ctx, key: string, at: number): void {
  dropInterruptsFor(c, key, at);
  if (!c.s.sessions[key]) return;
  const speaks = Object.values(c.s.speaking).some((m) => m.session === key);
  if (c.s.window?.session === key) c.out.push({ kind: "ear", cmd: { cmd: "cancel" } });
  const sessions = { ...c.s.sessions };
  delete sessions[key];
  c.s = { ...c.s, sessions };
  // After the session is gone, so its own dropped confirmations leave no note for a chat that no longer exists.
  if (speaks) hush(c, at);
  c.s = {
    ...c.s,
    window: c.s.window?.session === key ? null : c.s.window,
    openAt: c.s.openAt?.session === key ? null : c.s.openAt,
    closing: c.s.closing?.session === key ? null : c.s.closing,
    focus: c.s.focus === key ? null : c.s.focus,
  };
}

/** One step of the conversation controller. Pure: the same state and event give the same result. */
export function step(state: ConversationState, event: ConversationEvent, deps: ConversationDeps): { state: ConversationState; effects: Effect[] } {
  const c: Ctx = { s: state, out: [], deps };
  switch (event.t) {
    case "mode": {
      const cur = state.sessions[event.session];
      if (event.on) {
        const next: SessionVoice = {
          on: true,
          name: event.name ?? cur?.name ?? event.session,
          lastExchange: event.at,
          announced: cur?.announced ?? [],
          settled: cur?.settled ?? [],
          open: cur?.open ?? [],
          approvals: [],
          pendingInterrupt: null,
          askedStart: null,
          pendingStart: null,
        };
        c.s = { ...c.s, sessions: { ...c.s.sessions, [event.session]: next }, focus: c.s.focus ?? event.session };
        if (!cur?.on) {
          c.out.push(note(event.session, "info", "mode.on", TEXT[state.config.lang].modeOn));
          // Questions still open from before the mode went off are announced again, once.
          for (const q of next.open) if (!next.settled.includes(q.id)) speakQuestion(c, event.session, event.at, q);
        }
      } else {
        if (cur?.on) endMode(c, event.session, "mode.off", TEXT[state.config.lang].modeOff, event.at);
        else if (cur) patch(c, event.session, { on: false });
      }
      break;
    }
    case "line":
      onLine(c, event.session, event.at, event.line);
      break;
    case "prose": {
      const { question, options } = parseProse(event.text);
      const v = session(c, event.session);
      if (v && question) announceQuestion(c, event.session, event.id, event.at, question, options, options.length > 0, true);
      break;
    }
    case "screen.answered":
      settle(c, event.session, event.id, event.at);
      break;
    case "start.result":
      onStartResult(c, event.session, event.at, event.rid, event.result);
      break;
    case "session.gone":
      forget(c, event.session, event.at);
      break;
    case "key.open": {
      const key = event.session ?? c.s.focus;
      const v = key ? session(c, key) : null;
      if (key && v) {
        patch(c, key, { lastExchange: event.at });
        openWindow(c, key, event.at, v.open.at(-1)?.id ?? null);
      }
      break;
    }
    case "ear":
      if (event.ev.t === "voice.final") onFinal(c, event.at, event.ev.text);
      else if (event.ev.t === "voice.said") onSaid(c, event.at, event.ev.id);
      else if (event.ev.t === "voice.error") onVoiceError(c, event.ev.code, event.ev.message);
      break;
    case "lock":
    case "sleep":
      for (const key of Object.keys(c.s.sessions)) endMode(c, key, "mode.locked", TEXT[state.config.lang].locked, event.at);
      break;
    case "tick":
      onTick(c, event.at);
      break;
  }
  return { state: c.s, effects: c.out };
}
