import type { QuietHours } from "../quiet-hours.js";
import type { VoiceCommand as EarCommand, VoiceEvent, VoiceLang } from "../protocol/voice.js";
import { spoken, type SpeechOutput } from "./speech-filter.js";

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
}

/** The session-line events this reducer reads; the rest of a session's lines are ignored. */
export type ConversationLine =
  | { t: "question.requested"; id: string; toolId?: string; questions: { question: string; options: string[]; multiSelect?: boolean }[] }
  | { t: "question.resolved"; id: string; answers?: Record<string, string> | null }
  | { t: "approval.requested"; id: string; tool: string; summary?: string }
  | { t: "approval.resolved"; id: string }
  | { t: "turn.end"; ok: boolean; durationMs?: number | null; costUsd?: number | null }
  | { t: "error"; message: string };

export type ConversationEvent =
  | { t: "mode"; session: string; name?: string; on: boolean; at: number }
  | { t: "line"; session: string; at: number; line: ConversationLine }
  | { t: "prose"; session: string; at: number; id: string; text: string }
  | { t: "screen.answered"; session: string; at: number; id: string }
  /** The owner opens the mic by key; it only does anything inside conversation mode. */
  | { t: "key.open"; at: number; session?: string }
  | { t: "ear"; at: number; ev: VoiceEvent }
  | { t: "lock"; at: number }
  | { t: "sleep"; at: number }
  | { t: "tick"; at: number };

export type Effect =
  | { kind: "ear"; cmd: EarCommand }
  | { kind: "note"; session: string | null; level: "info" | "refused"; code: string; text: string }
  | { kind: "answer"; session: string; questionId: string; question: string; index: number; option: string }
  | { kind: "interrupt"; session: string }
  | { kind: "dictation"; session: string; text: string }
  | { kind: "command"; session: string; command: GrammarResult };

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
}

export interface SessionVoice {
  on: boolean;
  name: string;
  lastExchange: number;
  announced: string[];
  settled: string[];
  open: OpenQuestion[];
  approvals: string[];
  pendingInterrupt: { key: string; name: string; until: number } | null;
}

type SpeechKind = "question" | "confirm" | "info";

export interface ConversationState {
  config: ConversationConfig;
  sessions: Record<string, SessionVoice>;
  /** The last sentence id of each announcement still being spoken. */
  speaking: Record<string, { session: string; kind: SpeechKind; questionId: string | null }>;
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
  },
} as const;

const APPROVAL_WORDS = new Set([
  "erlauben", "erlaube", "erlaubt", "genehmigen", "genehmige", "freigeben", "gib", "immer", "ja", "nein", "ablehnen", "verweigern", "okay", "ok",
  "allow", "approve", "always", "yes", "no", "deny", "reject", "yep", "nope", "go", "ahead",
]);
const YES_WORDS = new Set(["ja", "yes", "yep", "bestatige", "confirm", "genau", "jawohl"]);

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

const note = (session: string | null, level: "info" | "refused", code: string, text: string): Effect => ({ kind: "note", session, level, code, text });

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

function say(c: Ctx, key: string, kind: SpeechKind, text: string, at: number, questionId: string | null = null): void {
  const lines = spoken(text, { quiet: c.s.config.quiet, now: new Date(at), output: c.s.config.output, lang: c.s.config.lang });
  if (!lines.length) return;
  let seq = c.s.seq;
  let last = "";
  for (const line of lines) {
    last = `c${++seq}`;
    c.out.push({ kind: "ear", cmd: { cmd: "say", id: last, text: line } });
  }
  c.s = {
    ...c.s,
    seq,
    speaking: { ...c.s.speaking, [last]: { session: key, kind, questionId } },
    lastSpoken: { text: lines.join(" "), until: Number.MAX_SAFE_INTEGER },
  };
  patch(c, key, { lastExchange: at });
}

function closeListening(c: Ctx, why: "window" | "all"): void {
  if (c.s.window) c.out.push({ kind: "ear", cmd: { cmd: "stop" } });
  c.s = { ...c.s, window: null, openAt: why === "all" ? null : c.s.openAt };
}

function endMode(c: Ctx, key: string, code: string, text: string): void {
  const v = c.s.sessions[key];
  if (!v?.on) return;
  patch(c, key, { on: false, open: [], approvals: [], pendingInterrupt: null });
  if (c.s.window?.session === key) closeListening(c, "all");
  if (c.s.openAt?.session === key) c.s = { ...c.s, openAt: null };
  const mine = Object.entries(c.s.speaking).filter(([, m]) => m.session === key);
  if (mine.length) {
    c.out.push({ kind: "ear", cmd: { cmd: "hush" } });
    const speaking = { ...c.s.speaking };
    for (const [id] of mine) delete speaking[id];
    c.s = { ...c.s, speaking };
  }
  if (c.s.focus === key) c.s = { ...c.s, focus: null };
  c.out.push(note(key, "info", code, text));
}

function parseProse(text: string): { question: string; options: string[] } {
  const options: string[] = [];
  const rest: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/)) {
    const m = /^\s*\d{1,2}[.)]\s+(.+?)\s*$/.exec(line);
    if (m) options.push(m[1]!);
    else if (!/^\s*(?:\*\*)?(?:Empfehlung|Recommendation)(?:\*\*)?\s*:/i.test(line)) rest.push(line);
  }
  const paragraphs = rest.join("\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return { question: paragraphs.join(" ").slice(0, 600), options };
}

function announceQuestion(c: Ctx, key: string, id: string, at: number, question: string, options: string[], answerable: boolean): void {
  const v = session(c, key);
  if (!v || v.announced.includes(id)) return;
  patch(c, key, { announced: [...v.announced, id] });
  if (v.settled.includes(id)) return;
  const t = TEXT[c.s.config.lang];
  const parts = [t.question(v.name, question)];
  if (answerable) {
    patch(c, key, { open: [...v.open, { id, question, options }] });
    options.forEach((o, i) => parts.push(t.option(i + 1, o)));
  } else {
    parts.push(t.screenOnly);
  }
  c.s = { ...c.s, focus: key };
  say(c, key, answerable ? "question" : "info", parts.join(". ").replace(/\.\./g, "."), at, answerable ? id : null);
}

function settle(c: Ctx, key: string, id: string): void {
  const v = c.s.sessions[key];
  if (!v) return;
  const spokenNow = Object.entries(c.s.speaking).find(([, m]) => m.session === key && m.questionId === id);
  patch(c, key, { settled: v.settled.includes(id) ? v.settled : [...v.settled, id], open: v.open.filter((q) => q.id !== id), approvals: v.approvals.filter((a) => a !== id) });
  if (c.s.openAt?.session === key && c.s.openAt.questionId === id) c.s = { ...c.s, openAt: null };
  if (spokenNow) {
    const speaking = { ...c.s.speaking };
    delete speaking[spokenNow[0]];
    c.s = { ...c.s, speaking };
    c.out.push({ kind: "ear", cmd: { cmd: "hush" } });
  }
}

function onLine(c: Ctx, key: string, at: number, line: ConversationLine): void {
  const v = c.s.sessions[key];
  if (!v) return;
  if (line.t === "question.resolved") {
    settle(c, key, line.id);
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
    announceQuestion(c, key, line.id, at, q.question, q.options, answerable);
  } else if (line.t === "approval.requested") {
    if (v.approvals.includes(line.id) || v.announced.includes(line.id)) return;
    patch(c, key, { approvals: [...v.approvals, line.id], announced: [...v.announced, line.id] });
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
    const words = norm(text);
    if (at <= pending.until && words.length <= 3 && words.some((w) => YES_WORDS.has(w)) && !words.includes("nicht") && !words.includes("not")) {
      c.out.push({ kind: "interrupt", session: pending.key });
    } else {
      c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
    }
    return;
  }

  const cmd = c.deps.parse(text, lang);
  switch (cmd.kind) {
    case "hush":
      c.out.push({ kind: "ear", cmd: { cmd: "hush" } });
      c.s = { ...c.s, speaking: {}, openAt: null };
      return;
    case "interrupt": {
      const target = c.deps.resolveTarget(cmd.session, key);
      if (!target) {
        c.out.push(note(key, "refused", "interrupt.no_target", t.noTarget));
        say(c, key, "info", t.noTarget, at);
        return;
      }
      patch(c, key, { pendingInterrupt: { key: target.key, name: target.name, until: at + c.s.config.confirmMs } });
      say(c, key, "confirm", t.confirm(target.name), at);
      return;
    }
    case "conversation":
      if (!cmd.on) endMode(c, key, "mode.off", t.modeOff);
      return;
    case "refused":
      c.out.push(note(key, "refused", `refused.${cmd.category}`, cmd.reason));
      say(c, key, "info", cmd.reason, at);
      return;
    case "dictation":
      break;
    default:
      c.out.push({ kind: "command", session: key, command: cmd });
      return;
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
      c.out.push({ kind: "answer", session: key, questionId: id, question: q.question, index, option: q.options[index]! });
      settle(c, key, id);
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

function onSaid(c: Ctx, at: number, id: string): void {
  const m = c.s.speaking[id];
  if (!m) return;
  const speaking = { ...c.s.speaking };
  delete speaking[id];
  c.s = { ...c.s, speaking };
  if (c.s.lastSpoken && Object.keys(speaking).length === 0) c.s = { ...c.s, lastSpoken: { ...c.s.lastSpoken, until: at + c.s.config.echoMs } };
  const v = session(c, m.session);
  if (!v) return;
  const opens = m.kind === "confirm" || (m.kind === "question" && c.s.config.autoOpen);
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
    if (at - v.lastExchange >= c.s.config.idleMs) endMode(c, key, "mode.idle", t.idle);
  }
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
          open: [],
          approvals: [],
          pendingInterrupt: null,
        };
        c.s = { ...c.s, sessions: { ...c.s.sessions, [event.session]: next }, focus: c.s.focus ?? event.session };
        if (!cur?.on) c.out.push(note(event.session, "info", "mode.on", TEXT[state.config.lang].modeOn));
      } else {
        if (cur?.on) endMode(c, event.session, "mode.off", TEXT[state.config.lang].modeOff);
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
      if (v && question) announceQuestion(c, event.session, event.id, event.at, question, options, options.length > 0);
      break;
    }
    case "screen.answered":
      settle(c, event.session, event.id);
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
      break;
    case "lock":
    case "sleep":
      for (const key of Object.keys(c.s.sessions)) endMode(c, key, "mode.locked", TEXT[state.config.lang].locked);
      break;
    case "tick":
      onTick(c, event.at);
      break;
  }
  return { state: c.s, effects: c.out };
}
