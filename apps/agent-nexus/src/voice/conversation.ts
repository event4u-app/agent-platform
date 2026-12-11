import { inQuietHours, type QuietHours } from "../quiet-hours.js";
import type { VoiceCommand as EarCommand, VoiceEvent, VoiceLang } from "../protocol/voice.js";
import { spoken, type SpeechOutput } from "./speech-filter.js";
import { pickTarget } from "./target.js";

/** The result of the fixed grammar for one utterance (the shape `grammar.ts` returns). */
export type GrammarResult =
  | { kind: "status"; scope: "running" | "waiting" | "session"; session: string | null; callsModel: false }
  | { kind: "hush" }
  | { kind: "interrupt"; session: string | null; needsConfirm: true }
  | { kind: "start"; project: string; agent: string | null; prompt: string | null }
  /** Text for a running session named by voice (2.6); sent only behind `sendOthers`, after a heard yes. */
  | { kind: "send"; session: string; text: string }
  | { kind: "conversation"; on: boolean }
  | { kind: "mute"; on: boolean }
  | { kind: "later" }
  /** Allow once (3.7): only an intent; the reducer decides whether and to which approval it applies. */
  | { kind: "approve" }
  | { kind: "dictation"; text: string }
  | { kind: "refused"; category: string; reason: string };

/** OQ-V3's three states (`src/voice/settings.ts`); `off` is the default. */
export type ApprovalsByVoice = "off" | "key-held" | "allowed";

/** Everything that needs the grammar, the option matcher or the session list is injected, so this stays pure. */
export interface ConversationDeps {
  parse: (text: string, lang: VoiceLang) => GrammarResult;
  select: (spoken: string, lang: VoiceLang, options: string[]) => number | null;
  /** Resolves a spoken session name (null: none given) to one session; null when it is not exactly one. */
  resolveTarget: (spoken: string | null, session: string) => { key: string; name: string } | null;
  /** The sessions the window already lists, for a status answer (D5: no model, no new process). Absent: none known. */
  sessions?: () => readonly StatusSession[];
  /** Whether an allow-once for this session can reach its own bridge now (the window: it is the open chat). Absent: yes. */
  canApprove?: (session: string) => boolean;
  /**
   * Resolves a spoken session name for a send (2.6) against the sessions the window lists: one session, the names of
   * several similar ones, or null for none. Never all. Absent: no session is known, so nothing is ever sent.
   */
  resolveSendTarget?: (spoken: string) => { key: string; name: string } | { ask: string[] } | null;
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
  /** `decision`: how the bridge resolved it; only `allow` confirms an allow-once given by voice. */
  | { t: "approval.resolved"; id: string; decision?: "allow" | "deny" }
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

/**
 * What `agent-nexus voice send … --json` answered (`deliver.ts`), as far as the conversation reads it. `failed`: the
 * call itself failed (the reason is the error); `unsupported`: this CLI has no `voice send`; `off`: the settings read at
 * the yes said `sendOthers` is off (or could not be read), so the call was never made.
 */
export interface SendResult {
  status: "delivered" | "queued" | "refused" | "expired" | "failed" | "unsupported" | "off";
  via?: "chat" | "host" | null;
  reason?: string;
}

export type ConversationEvent =
  | { t: "mode"; session: string; name?: string; on: boolean; at: number }
  | { t: "line"; session: string; at: number; line: ConversationLine }
  | { t: "prose"; session: string; at: number; id: string; text: string }
  | { t: "screen.answered"; session: string; at: number; id: string }
  /** The app's answer to a `start` effect: the CLI's result, fed back with the effect's `rid`. */
  | { t: "start.result"; session: string; at: number; rid: string; result: StartResult }
  /** The app's answer to a `send` effect: the CLI's result, fed back with the effect's `rid`. */
  | { t: "send.result"; session: string; at: number; rid: string; result: SendResult }
  /** The session's chat closed or its bridge restarted: everything the reducer keeps for it goes. */
  | { t: "session.gone"; session: string; at: number }
  /** The owner opens the mic by key; it only does anything inside conversation mode. */
  | { t: "key.open"; at: number; session?: string }
  /** The Talk key went down (`held`) or up: with approvals `key-held`, allow once applies only while it is down. */
  | { t: "key.hold"; at: number; held: boolean }
  /** The open chat's bridge did not take the allow-once for `approvalId` (it refused the command, or the chat is gone). */
  | { t: "approve.failed"; session: string; at: number; approvalId: string }
  /** The app's answer to a `tone` effect, with its `rid`: `ok` only when the tone played to its end. */
  | { t: "tone.done"; at: number; rid: string; ok: boolean }
  /** The voice settings changed (Settings › Voice, or read again): they count from now on. */
  | { t: "settings"; at: number; approvals: ApprovalsByVoice; autoOpen: boolean; sendOthers?: boolean }
  | { t: "ear"; at: number; ev: VoiceEvent }
  | { t: "lock"; at: number }
  | { t: "sleep"; at: number }
  | { t: "tick"; at: number };

export type Effect =
  | { kind: "ear"; cmd: EarCommand }
  /** `params`: what the window shows beside the code (names a speaker leaves out). */
  | { kind: "note"; session: string | null; level: "info" | "refused"; code: string; text: string; params?: Record<string, string> }
  | { kind: "answer"; session: string; questionId: string; question: string; index: number; option: string }
  /** Allow once (3.7), bound to the approval that was read out and heard; never "always". Only the window's own bridge carries it out. */
  | { kind: "approve"; session: string; approvalId: string }
  /** A short tone before the mic opens by itself (OQ-V6); the mic opens only on its `tone.done` with `ok`, by `rid`. */
  | { kind: "tone"; session: string; rid: string }
  | { kind: "interrupt"; session: string }
  | { kind: "dictation"; session: string; text: string }
  /**
   * Runs `voice start`; `confirm: null` only asks for an announcement, a token starts what that announcement named.
   * `rid` is unique per request; the app hands it back on the `start.result` it produces.
   */
  | { kind: "start"; session: string; rid: string; project: string; agent: string | null; prompt: string; confirm: string | null }
  /** Runs `voice send <target> <text>` once, after a heard yes (2.6); the app hands `rid` back on its `send.result`. */
  | { kind: "send"; session: string; rid: string; target: string; text: string }
  /** Only the mute command is carried out outside the reducer: it belongs to the ear. */
  | { kind: "command"; session: string; command: Extract<GrammarResult, { kind: "mute" }> };

export interface ConversationConfig {
  lang: VoiceLang;
  quiet: QuietHours | null;
  output: SpeechOutput;
  /** OQ-V6: a read-out question opens the mic by itself after a tone; the first unanswered window ends the mode. Off by default. */
  autoOpen: boolean;
  /** OQ-V3: whether a spoken "allow" may allow a read-out approval once. Off by default. */
  approvals: ApprovalsByVoice;
  /** 2.6: whether "tell <session>: <text>" may send to a session other than this one. Off by default. */
  sendOthers: boolean;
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
  /** Approvals whose announcement was heard to its last sentence: only these may be allowed by voice (3.7). */
  heardApprovals: string[];
  /** `heard` turns true only on the `voice.said` of `sayId` without an OS-voice error; before that a yes confirms nothing. */
  pendingInterrupt: { key: string; name: string; until: number; heard: boolean; sayId: string } | null;
  /** The start this session asked the CLI to announce, by its request id; a result for any other id is not confirmable. */
  askedStart: { rid: string; project: string; agent: string | null; prompt: string } | null;
  /** Set only by a spoken `announced` result; the only source of a start effect that carries a token. */
  pendingStart: { project: string; agent: string | null; prompt: string; token: string; until: number; heard: boolean; sayId: string } | null;
  /** An allow-once sent to the bridge and not yet resolved by it: nothing is confirmed until the bridge allowed it (3.7). */
  applying: { id: string; until: number } | null;
  /** A send named and announced (2.6, 4.2); `heard` turns true only on the `voice.said` of `sayId`, like a start. */
  pendingSend: { rid: string; key: string; name: string; text: string; until: number; heard: boolean; sayId: string } | null;
  /** What was asked aloud last, a question (its id) or a confirmation (its `sayId`): Talk answers that one. */
  lastAsk: { kind: "question" | "confirm"; id: string } | null;
  /** The sends that went out after a heard yes, each until its own result (by `rid`) is told; any other result is not. */
  sending: { rid: string; key: string; name: string }[];
}

type SpeechKind = "question" | "confirm" | "info" | "approval";

export interface ConversationState {
  config: ConversationConfig;
  sessions: Record<string, SessionVoice>;
  /** The last sentence id of each announcement still being spoken. */
  speaking: Record<string, { session: string; kind: SpeechKind; questionId: string | null; lines: string[]; failed: boolean }>;
  /** The ear reported an OS-voice failure; it belongs to the next `voice.said` (the ear sends them in that order). */
  voiceError: boolean;
  /** `auto`: opened by itself after a question (OQ-V6), not by the person's key. */
  openAt: { session: string; at: number; questionId: string | null; auto: boolean; confirms: string[] } | null;
  /** `approvalId`: the newest open approval when the window opened; an "allow" heard in it applies to that one only. */
  /**
   * `confirms`: the announcements (their `sayId`) a yes heard in this window may confirm: the one heard confirmation that
   * opened it, or the ones already announced when Talk opened it with no question open (each still only once heard). A window opened for a question
   * confirms nothing, so a "yes" meant for the question never starts, stops or sends anything.
   */
  window: { session: string; closesAt: number; questionId: string | null; auto: boolean; approvalId: string | null; confirms: string[] } | null;
  /** A window that closed on time: the final its `stop` produces still belongs to it, and only that one. */
  closing: { session: string; questionId: string | null; until: number; auto: boolean; approvalId: string | null; confirms: string[] } | null;
  /** A self-opening mic whose tone is playing: it opens only on that tone's `tone.done` with `ok`. */
  toning: { session: string; questionId: string | null; rid: string } | null;
  /** The Talk key is down (3.7 `key-held`). */
  held: boolean;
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
      approvals: "off",
      sendOthers: false,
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
    toning: null,
    held: false,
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
    approvalHeld: (name: string, tool: string) => `Approval needed in ${name} for ${tool}. To allow it once, hold Talk and say allow.`,
    approvalAllowed: (name: string, tool: string) => `Approval needed in ${name} for ${tool}. To allow it once, press Talk and say allow.`,
    approvalOff: "Allowing by voice is off. Approve it on the screen, or turn it on in Settings, Voice.",
    approvalNotHeld: "Nothing was allowed. Hold Talk while you say allow.",
    approvalNotHeard: "Nothing was allowed. Wait until the approval was read out, then say allow.",
    approvalNone: "No approval here waits for an answer.",
    approvalDone: "Allowed once.",
    approvalNotOpen: "That chat is not open here, so nothing was allowed.",
    approvalSettled: "That approval is no longer open, so nothing was allowed.",
    approvalNotApplied: "Nothing was allowed by voice: the chat did not apply it. Look at the screen.",
    approvalApplying: "Still allowing that one.",
    noTone: "The mic did not open by itself because the tone could not play. Press Talk to answer.",
    unanswered: "Conversation mode ended because nobody answered.",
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
    sendOff: "Sending to other sessions by voice is off. Nothing was sent. Turn it on in Settings, Voice.",
    sendNoText: "Nothing was sent. Say the session's name, then what to send.",
    sendUnknown: "I don't know a session by that name. Nothing was sent.",
    sendWhich: (list: string) => `Which one: ${list}? Nothing was sent. Say it again with the full name.`,
    sendWhichCount: (n: number) => `${n} sessions match that name. Nothing was sent. The names are on the screen; say it again with the full name.`,
    sendUnspoken: "That session's name cannot be read aloud here, so it cannot be confirmed by voice. Nothing was sent. Send it from the session itself.",
    sendAnnounce: (name: string, words: number) => `Send ${words === 1 ? "one word" : `${words} words`} to ${name}? Say yes to send.`,
    sendAnnounceText: (name: string, text: string) => `Send to ${name}: ${text}. Say yes to send.`,
    sendCancelled: "Nothing was sent.",
    sendQuiet: "Quiet hours: the confirmation cannot be heard, so nothing was sent.",
    sendGone: (name: string) => `${name} is gone, so nothing was sent.`,
    sendSent: (name: string) => `Sent to ${name}.`,
    sendTyped: (name: string) => `Put into the input line of ${name}. Press Enter there.`,
    sendQueued: (name: string) => `Queued for ${name}.`,
    sendFailed: (name: string) => `Could not send to ${name}. The reason is on the screen.`,
  },
  de: {
    question: (name: string, q: string) => `Frage in ${name}: ${q}`,
    option: (n: number, o: string) => `${n}: ${o}`,
    screenOnly: "Beantworte diese am Bildschirm.",
    approval: (name: string, tool: string) => `Freigabe nötig in ${name} für ${tool}. Das geht nur am Bildschirm oder mit einer Taste.`,
    approvalRefused: "Freigaben gehen nicht per Sprache. Nimm den Bildschirm oder eine Taste.",
    approvalHeld: (name: string, tool: string) => `Freigabe nötig in ${name} für ${tool}. Um sie einmal zu erlauben, halte Sprechen gedrückt und sag erlauben.`,
    approvalAllowed: (name: string, tool: string) => `Freigabe nötig in ${name} für ${tool}. Um sie einmal zu erlauben, drück Sprechen und sag erlauben.`,
    approvalOff: "Erlauben per Stimme ist aus. Gib die Freigabe am Bildschirm, oder schalte es in den Einstellungen unter Stimme ein.",
    approvalNotHeld: "Nichts wurde erlaubt. Halte Sprechen gedrückt, während du erlauben sagst.",
    approvalNotHeard: "Nichts wurde erlaubt. Warte, bis die Freigabe vorgelesen ist, dann sag erlauben.",
    approvalNone: "Hier wartet keine Freigabe auf eine Antwort.",
    approvalDone: "Einmal erlaubt.",
    approvalNotOpen: "Dieser Chat ist hier nicht offen, deshalb wurde nichts erlaubt.",
    approvalSettled: "Diese Freigabe ist nicht mehr offen, deshalb wurde nichts erlaubt.",
    approvalNotApplied: "Per Stimme wurde nichts erlaubt: Der Chat hat es nicht übernommen. Schau auf den Bildschirm.",
    approvalApplying: "Die wird gerade erlaubt.",
    noTone: "Das Mikrofon hat sich nicht von selbst geöffnet, weil der Ton nicht abgespielt werden konnte. Drück Sprechen, um zu antworten.",
    unanswered: "Gesprächsmodus beendet, weil niemand geantwortet hat.",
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
    sendOff: "Senden an andere Sitzungen per Stimme ist aus. Nichts wurde gesendet. Schalte es in den Einstellungen unter Stimme ein.",
    sendNoText: "Nichts wurde gesendet. Sag den Namen der Sitzung und dann, was sie bekommen soll.",
    sendUnknown: "Eine Sitzung mit diesem Namen kenne ich nicht. Nichts wurde gesendet.",
    sendWhich: (list: string) => `Welche: ${list}? Nichts wurde gesendet. Sag es noch einmal mit dem vollen Namen.`,
    sendWhichCount: (n: number) => `${n} Sitzungen passen zu dem Namen. Nichts wurde gesendet. Die Namen stehen am Bildschirm; sag es noch einmal mit dem vollen Namen.`,
    sendUnspoken: "Der Name dieser Sitzung kann hier nicht vorgelesen werden, deshalb kann er nicht per Stimme bestätigt werden. Nichts wurde gesendet. Sende es aus der Sitzung selbst.",
    sendAnnounce: (name: string, words: number) => `${words === 1 ? "Ein Wort" : `${words} Wörter`} an ${name} senden? Sag ja zum Senden.`,
    sendAnnounceText: (name: string, text: string) => `An ${name} senden: ${text}. Sag ja zum Senden.`,
    sendCancelled: "Nichts wurde gesendet.",
    sendQuiet: "Ruhezeit: Die Bestätigung kann nicht gehört werden, deshalb wurde nichts gesendet.",
    sendGone: (name: string) => `${name} ist weg, deshalb wurde nichts gesendet.`,
    sendSent: (name: string) => `An ${name} gesendet.`,
    sendTyped: (name: string) => `In die Eingabezeile von ${name} gesetzt. Drück dort Enter.`,
    sendQueued: (name: string) => `Für ${name} eingereiht.`,
    sendFailed: (name: string) => `Konnte nicht an ${name} senden. Den Grund siehst du am Bildschirm.`,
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
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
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
  if (kind === "confirm") patch(c, key, { lastExchange: at, lastAsk: { kind, id: last } });
  else if (kind === "question" && questionId) patch(c, key, { lastExchange: at, lastAsk: { kind, id: questionId } });
  else patch(c, key, { lastExchange: at });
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
    if (v.pendingSend && cut.has(v.pendingSend.sayId)) {
      patch(c, key, { pendingSend: null });
      c.out.push(note(key, "info", "send.cancelled", t.sendCancelled));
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
  // A send still waiting for its yes is dropped and said so; one already sent keeps `sending`, so its result is noted.
  if (v.pendingSend) c.out.push(note(key, "info", "send.cancelled", TEXT[c.s.config.lang].sendCancelled));
  // An open agent question stays open while the mode is off; it is announced again when the mode returns.
  patch(c, key, { on: false, open: v.open.filter((q) => !q.prose), approvals: [], heardApprovals: [], pendingInterrupt: null, askedStart: null, pendingStart: null, applying: null, pendingSend: null });
  if (c.s.window?.session === key) closeListening(c, "all");
  if (c.s.openAt?.session === key) c.s = { ...c.s, openAt: null };
  if (c.s.toning?.session === key) c.s = { ...c.s, toning: null };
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

/** A send waits for a yes to reach `target`; once that session is gone, a yes must not send anything. */
function dropSendsTo(c: Ctx, target: string, at: number): void {
  const t = TEXT[c.s.config.lang];
  for (const [key, v] of Object.entries(c.s.sessions)) {
    const p = v.pendingSend;
    if (!p || p.key !== target || key === target) continue;
    patch(c, key, { pendingSend: null });
    dropSpeech(c, p.sayId, at);
    c.out.push(note(key, "info", "send.target_gone", t.sendGone(p.name), { name: p.name }));
  }
}

function settle(c: Ctx, key: string, id: string, at: number): void {
  const v = c.s.sessions[key];
  if (!v) return;
  const spokenNow = Object.entries(c.s.speaking).find(([, m]) => m.session === key && m.questionId === id);
  patch(c, key, { settled: remember(v.settled, id), open: v.open.filter((q) => q.id !== id), approvals: v.approvals.filter((a) => a !== id), heardApprovals: v.heardApprovals.filter((a) => a !== id) });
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
    const applied = v.applying?.id === line.id;
    patch(c, key, { approvals: v.approvals.filter((a) => a !== line.id), heardApprovals: v.heardApprovals.filter((a) => a !== line.id), ...(applied ? { applying: null } : {}) });
    if (!applied) return;
    // Confirmed only now, and only when the bridge allowed it; resolved any other way, nothing was allowed by voice.
    if (line.decision === "allow") {
      const t = TEXT[c.s.config.lang];
      patch(c, key, { settled: remember(c.s.sessions[key]!.settled, line.id) });
      c.out.push(note(key, "info", "approval.allowed", t.approvalDone));
      if (session(c, key)) say(c, key, "info", t.approvalDone, at);
    } else notApplied(c, key, at);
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
    const how = c.s.config.approvals;
    const text = how === "key-held" ? t.approvalHeld(v.name, line.tool) : how === "allowed" ? t.approvalAllowed(v.name, line.tool) : t.approval(v.name, line.tool);
    say(c, key, "approval", text, at, line.id);
  } else if (line.t === "turn.end") {
    say(c, key, "info", line.ok ? t.done(v.name) : t.failed(v.name), at);
  }
}

function openWindow(c: Ctx, key: string, at: number, questionId: string | null, auto = false, approvalId: string | null = null, confirms: string[] = []): void {
  if (c.s.window) return;
  if (auto) {
    // The mic opening by itself is announced by a tone first (OQ-V6): it opens only once the app says the tone
    // played to its end (`tone.done`). The person's own key needs none.
    if (c.s.toning) return;
    const seq = c.s.seq + 1;
    const rid = `t${seq}`;
    c.out.push({ kind: "tone", session: key, rid });
    c.s = { ...c.s, seq, toning: { session: key, questionId, rid }, openAt: null };
    return;
  }
  listen(c, key, at, questionId, false, approvalId, confirms);
}

function listen(c: Ctx, key: string, at: number, questionId: string | null, auto: boolean, approvalId: string | null, confirms: string[] = []): void {
  c.out.push({ kind: "ear", cmd: { cmd: "listen", lang: c.s.config.lang } });
  c.s = { ...c.s, window: { session: key, closesAt: at + c.s.config.windowMs, questionId, auto, approvalId, confirms }, openAt: null };
}

/** The confirmations a session has announced when Talk opens the mic: a yes in it may answer only these, once heard. */
function announcedConfirms(v: SessionVoice): string[] {
  return [v.pendingInterrupt, v.pendingStart, v.pendingSend].flatMap((p) => (p ? [p.sayId] : []));
}

/** The tone's result: the self-opening mic opens only after a tone that played, and only while it is still wanted. */
function onToneDone(c: Ctx, at: number, rid: string, ok: boolean): void {
  const tn = c.s.toning;
  if (!tn || tn.rid !== rid) return;
  c.s = { ...c.s, toning: null };
  if (!session(c, tn.session)) return;
  if (!ok) {
    c.out.push(note(tn.session, "info", "selfopen.no_tone", TEXT[c.s.config.lang].noTone));
    return;
  }
  if (c.s.config.autoOpen && !c.s.window) listen(c, tn.session, at, tn.questionId, true, null);
}

/** Settings › Voice changed: with selfOpen off, a self-open still to come is cancelled and a self-opened capture stops. */
function onSettings(c: Ctx, at: number, approvals: ApprovalsByVoice, autoOpen: boolean, sendOthers: boolean): void {
  c.s = { ...c.s, config: { ...c.s.config, approvals, autoOpen, sendOthers } };
  if (!sendOthers) {
    // Turned off while a send waits for its yes: it is dropped, and a late yes sends nothing.
    const t = TEXT[c.s.config.lang];
    for (const [key, v] of Object.entries(c.s.sessions)) {
      if (!v.pendingSend) continue;
      const p = v.pendingSend;
      patch(c, key, { pendingSend: null });
      dropSpeech(c, p.sayId, at);
      c.out.push(note(key, "info", "send.off", t.sendOff));
    }
  }
  if (autoOpen) return;
  if (c.s.openAt?.auto) c.s = { ...c.s, openAt: null };
  if (c.s.toning) c.s = { ...c.s, toning: null };
  if (c.s.window?.auto) {
    // Cancelled, not stopped: no final comes, so nothing is taken as an answer and the mode does not end as unanswered.
    c.out.push({ kind: "ear", cmd: { cmd: "cancel" } });
    c.s = { ...c.s, window: null };
  }
  if (c.s.closing?.auto) c.s = { ...c.s, closing: { ...c.s.closing, auto: false } };
}

/** An allow-once the bridge did not apply: nothing was allowed, and it is said; the approval stays open if it still is. */
function notApplied(c: Ctx, key: string, at: number): void {
  const t = TEXT[c.s.config.lang];
  c.out.push(note(key, "refused", "approval.not_applied", t.approvalNotApplied));
  if (session(c, key)) say(c, key, "info", t.approvalNotApplied, at);
}

/**
 * Allow once by voice (3.7). Applies only to the approval the listening window was opened for (the newest open
 * one at that moment), only while it is still open, only when the settings allow it, only after its announcement
 * was heard to the end, and with `key-held` only while Talk is down. It is confirmed only once the bridge resolved
 * it as allowed. Every refusal is noted and said, so the person learns why nothing changed.
 */
function approveByVoice(c: Ctx, key: string, at: number, id: string | null): void {
  const v = c.s.sessions[key]!;
  const t = TEXT[c.s.config.lang];
  const refuse = (code: string, text: string) => {
    c.out.push(note(key, "refused", code, text));
    say(c, key, "info", text, at);
  };
  if (v.applying) return refuse("approval.applying", t.approvalApplying);
  if (id === null) return refuse("approval.none", t.approvalNone);
  const how = c.s.config.approvals;
  if (how !== "key-held" && how !== "allowed") return refuse("approval.off", t.approvalOff);
  if (!v.approvals.includes(id)) return refuse("approval.settled", t.approvalSettled);
  if (!v.heardApprovals.includes(id)) return refuse("approval.not_heard", t.approvalNotHeard);
  if (how === "key-held" && !c.s.held) return refuse("approval.not_held", t.approvalNotHeld);
  if (c.deps.canApprove && !c.deps.canApprove(key)) return refuse("voice.not_open", t.approvalNotOpen);
  // Stays open until the bridge resolves it: "allowed once" is said only then (onLine), never before.
  patch(c, key, { applying: { id, until: at + c.s.config.confirmMs } });
  c.out.push({ kind: "approve", session: key, approvalId: id });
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
  const boundApproval = heard?.approvalId ?? null;
  // A yes confirms only an announcement this recording was opened for, or after (by Talk, with no question open).
  const confirms = heard?.confirms ?? [];
  const v = key ? session(c, key) : null;
  if (!key || !v) return;
  const echo = c.s.lastSpoken;
  const ownEcho = !!text.trim() && !!echo && at <= echo.until && similar(text, echo.text) >= c.s.config.echoThreshold;
  // A window that opened by itself and heard nothing, or only its own voice, was not answered: the mode ends (OQ-V6).
  if (heard?.auto && (!text.trim() || ownEcho)) {
    closeListening(c, "all");
    endMode(c, key, "mode.unanswered", TEXT[c.s.config.lang].unanswered, at);
    return;
  }
  if (!text.trim()) return;
  closeListening(c, "all");
  if (ownEcho) return;
  patch(c, key, { lastExchange: at });
  const t = TEXT[c.s.config.lang];
  const lang = c.s.config.lang;

  // Words heard for a question answer that question: a pending confirmation is neither confirmed nor cancelled by them.
  if (bound === null && v.pendingInterrupt) {
    const pending = v.pendingInterrupt;
    patch(c, key, { pendingInterrupt: null });
    // Words said before the confirmation was heard are not an answer to it.
    if (pending.heard && confirms.includes(pending.sayId) && isYes(text, at, pending.until)) {
      c.out.push({ kind: "interrupt", session: pending.key });
    } else {
      dropSpeech(c, pending.sayId, at);
      c.out.push(note(key, "info", "interrupt.cancelled", t.cancelled));
    }
    return;
  }

  if (bound === null && v.pendingStart) {
    const pending = v.pendingStart;
    patch(c, key, { pendingStart: null });
    if (pending.heard && confirms.includes(pending.sayId) && isYes(text, at, pending.until)) {
      c.out.push({ kind: "start", session: key, rid: nextRid(c), project: pending.project, agent: pending.agent, prompt: pending.prompt, confirm: pending.token });
    } else {
      dropSpeech(c, pending.sayId, at);
      c.out.push(note(key, "info", "start.cancelled", t.startCancelled));
      say(c, key, "info", t.startCancelled, at);
    }
    return;
  }

  if (bound === null && v.pendingSend) {
    const pending = v.pendingSend;
    patch(c, key, { pendingSend: null });
    if (!pending.heard || !confirms.includes(pending.sayId) || !isYes(text, at, pending.until)) {
      dropSpeech(c, pending.sayId, at);
      c.out.push(note(key, "info", "send.cancelled", t.sendCancelled));
      say(c, key, "info", t.sendCancelled, at);
      return;
    }
    // A yes inside quiet hours is not taken: nothing said then can be heard, so nothing is confirmed then either.
    if (inQuietHours(c.s.config.quiet, new Date(at))) {
      c.out.push(note(key, "refused", "send.quiet", t.sendQuiet, { name: pending.name, text: pending.text }));
      return;
    }
    // The target left the window's list while the yes was awaited: nothing goes to a session that is gone.
    const listed = c.deps.sessions?.();
    if (listed && !listed.some((x) => x.key === pending.key)) {
      c.out.push(note(key, "info", "send.target_gone", t.sendGone(pending.name), { name: pending.name }));
      say(c, key, "info", t.sendGone(pending.name), at);
      return;
    }
    patch(c, key, { sending: [...c.s.sessions[key]!.sending, { rid: pending.rid, key: pending.key, name: pending.name }] });
    c.out.push({ kind: "send", session: key, rid: pending.rid, target: pending.key, text: pending.text });
    return;
  }

  const cmd = c.deps.parse(text, lang);
  switch (cmd.kind) {
    case "hush":
      hush(c, at);
      c.s = { ...c.s, openAt: null, toning: null };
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
    case "send":
      askSend(c, key, at, cmd.session, cmd.text);
      return;
    case "later":
      later(c, key, at, bound);
      return;
    case "mute":
      c.out.push({ kind: "command", session: key, command: cmd });
      return;
    case "approve":
      approveByVoice(c, key, at, boundApproval);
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
 * "Tell <session>: <text>" (2.6, 4.2). The open chat itself gets the text in its composer (D4). Any other session only
 * behind `sendOthers`, named before anything is sent: a speaker hears the name and the word count, never the text
 * (D11), the window shows both; "yes" counts only after that announcement was heard, within `confirmMs`, for this
 * request. Two similar names are a question and an unknown name is said; never all sessions.
 */
function askSend(c: Ctx, key: string, at: number, spokenName: string, text: string): void {
  const t = TEXT[c.s.config.lang];
  const refuse = (code: string, said: string, params?: Record<string, string>) => {
    c.out.push(note(key, "refused", code, said, params));
    say(c, key, "info", said, at);
  };
  const body = text.trim();
  if (!body) return refuse("send.no_text", t.sendNoText);
  const target = c.deps.resolveSendTarget?.(spokenName) ?? null;
  if (target && "key" in target && target.key === key) {
    c.out.push({ kind: "dictation", session: key, text: body });
    return;
  }
  if (!c.s.config.sendOthers) return refuse("send.off", t.sendOff);
  const headphones = c.s.config.output === "headphones";
  if (target && "ask" in target) {
    // On a speaker the names stay on the screen (D11, AC9), as for a status question; headphones may read them.
    const list = target.ask.length > 1 ? `${target.ask.slice(0, -1).join(", ")} ${t.or} ${target.ask.at(-1)}` : target.ask.join(", ");
    c.out.push(note(key, "refused", "send.ambiguous", t.sendWhich(list), { names: target.ask.join(", ") }));
    say(c, key, "info", headphones ? t.sendWhich(list) : t.sendWhichCount(target.ask.length), at);
    return;
  }
  if (!target) return refuse("send.unknown", t.sendUnknown, { name: spokenName });
  const words = norm(body).length;
  const announcement = headphones ? t.sendAnnounceText(target.name, body) : t.sendAnnounce(target.name, words);
  // The person must hear whom it goes to (4.2): a name the speech filter would drop or replace (a path, a secret-shaped
  // run) can never be confirmed by voice. Quiet hours say nothing at all and are told below.
  const lines = spoken(announcement, { quiet: c.s.config.quiet, now: new Date(at), output: c.s.config.output, lang: c.s.config.lang });
  const flat = (x: string) => x.replace(/\s+/g, " ").trim();
  if (lines.length && !flat(lines.join(" ")).includes(flat(target.name))) return refuse("send.unspoken", t.sendUnspoken, { name: target.name });
  const rid = nextRid(c);
  c.out.push(note(key, "info", "send.announced", t.sendAnnounce(target.name, words), { name: target.name, text: body, words: String(words) }));
  const sayId = say(c, key, "confirm", announcement, at);
  // An announcement nobody can hear (quiet hours) can not be confirmed.
  if (!sayId) {
    c.out.push(note(key, "refused", "send.quiet", t.sendQuiet, { name: target.name, text: body }));
    return;
  }
  patch(c, key, { pendingSend: { rid, key: target.key, name: target.name, text: body, until: at + c.s.config.confirmMs, heard: false, sayId } });
}

/** The CLI's answer to a send: only the request that went out counts, and what is said comes from this answer alone. */
function onSendResult(c: Ctx, key: string, at: number, rid: string, r: SendResult): void {
  const v = c.s.sessions[key];
  const sent = v?.sending.find((x) => x.rid === rid);
  if (!v || !sent) return;
  patch(c, key, { sending: v.sending.filter((x) => x.rid !== rid) });
  const t = TEXT[c.s.config.lang];
  const name = sent.name;
  let code: string;
  let text: string;
  let level: "info" | "refused" = "info";
  let params: Record<string, string> | undefined = { name };
  if (r.status === "delivered") {
    code = r.via === "host" ? "send.typed" : "send.sent";
    text = r.via === "host" ? t.sendTyped(name) : t.sendSent(name);
  } else if (r.status === "queued") {
    code = "send.queued";
    text = t.sendQueued(name);
  } else if (r.status === "off") {
    level = "refused";
    code = "send.off";
    text = t.sendOff;
    params = undefined;
  } else {
    level = "refused";
    code = r.status === "unsupported" ? "send.unsupported" : "send.failed";
    text = t.sendFailed(name);
    if (r.status !== "unsupported") params = { name, reason: r.reason || r.status };
  }
  c.out.push(note(key, level, code, text, params));
  if (session(c, key)) say(c, key, "info", text, at);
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

/** Any negation or cancel word: "don't" in any apostrophe, any "-n't", and a "don t" the recogniser split in two. */
function negated(words: readonly string[]): boolean {
  return words.some((w, i) => NO_WORDS.has(w) || w.endsWith("n't") || (w.endsWith("n") && words[i + 1] === "t"));
}

function isYes(text: string, at: number, until: number): boolean {
  const words = norm(text);
  return at <= until && words.length <= 3 && words.some((w) => YES_WORDS.has(w)) && !negated(words);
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
  // An approval counts as heard only on the `said` of its last sentence, without an OS-voice error before it.
  if (m.kind === "approval" && !m.failed && m.questionId && v.approvals.includes(m.questionId) && !v.heardApprovals.includes(m.questionId)) {
    patch(c, m.session, { heardApprovals: [...v.heardApprovals, m.questionId] });
  }
  if (v.pendingStart?.sayId === id) {
    if (m.failed) {
      patch(c, m.session, { pendingStart: null });
      c.out.push(note(m.session, "info", "start.cancelled", t.startCancelled));
    } else {
      patch(c, m.session, { pendingStart: { ...v.pendingStart, heard: true, until: at + c.s.config.confirmMs } });
      armed = true;
    }
  }
  if (v.pendingSend?.sayId === id) {
    if (m.failed) {
      patch(c, m.session, { pendingSend: null });
      c.out.push(note(m.session, "info", "send.cancelled", t.sendCancelled));
    } else {
      patch(c, m.session, { pendingSend: { ...v.pendingSend, heard: true, until: at + c.s.config.confirmMs } });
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
  if (opens && !c.s.window) c.s = { ...c.s, openAt: { session: m.session, at: at + c.s.config.openDelayMs, questionId: m.questionId, auto: m.kind === "question", confirms: m.kind === "confirm" ? [id] : [] } };
}

function onTick(c: Ctx, at: number): void {
  const o = c.s.openAt;
  if (o && at >= o.at) {
    // The setting is checked again at the moment the mic would open by itself.
    if (session(c, o.session) && !c.s.window && (!o.auto || c.s.config.autoOpen)) openWindow(c, o.session, at, o.questionId, o.auto, null, o.confirms);
    else c.s = { ...c.s, openAt: null };
  }
  const w = c.s.window;
  if (w && at >= w.closesAt) {
    closeListening(c, "window");
    c.s = { ...c.s, closing: { session: w.session, questionId: w.questionId, until: at + c.s.config.windowMs, auto: w.auto, approvalId: w.approvalId, confirms: w.confirms } };
  }
  const t = TEXT[c.s.config.lang];
  // A self-opened window whose stop brought no final at all within its grace was not answered either.
  const gone = c.s.closing;
  if (gone && at > gone.until) {
    c.s = { ...c.s, closing: null };
    if (gone.auto) endMode(c, gone.session, "mode.unanswered", t.unanswered, at);
  }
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
    if (v.pendingSend && at > v.pendingSend.until) {
      patch(c, key, { pendingSend: null });
      c.out.push(note(key, "info", "send.cancelled", t.sendCancelled));
    }
    // The bridge never resolved the allow-once in time: as far as anyone knows, it was not applied.
    if (v.applying && at > v.applying.until) {
      patch(c, key, { applying: null });
      notApplied(c, key, at);
    }
    // With the self-opening mic the mode ends on its first unanswered window instead of on a clock (OQ-V6).
    if (!c.s.config.autoOpen && at - v.lastExchange >= c.s.config.idleMs) endMode(c, key, "mode.idle", t.idle, at);
  }
}

/**
 * A session whose chat closed or whose bridge restarted: everything kept for it goes, so a question cached from a
 * dead bridge is never announced again. Its speech is hushed, a window listening for it is cancelled (no final),
 * and a confirmation elsewhere that names it is dropped.
 */
function forget(c: Ctx, key: string, at: number): void {
  dropInterruptsFor(c, key, at);
  dropSendsTo(c, key, at);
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
    toning: c.s.toning?.session === key ? null : c.s.toning,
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
          heardApprovals: [],
          pendingInterrupt: null,
          askedStart: null,
          pendingStart: null,
          applying: null,
          pendingSend: null,
          lastAsk: null,
          sending: cur?.sending ?? [],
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
    case "send.result":
      onSendResult(c, event.session, event.at, event.rid, event.result);
      break;
    case "session.gone":
      forget(c, event.session, event.at);
      break;
    case "key.open": {
      const key = event.session ?? c.s.focus;
      const v = key ? session(c, key) : null;
      if (key && v) {
        patch(c, key, { lastExchange: event.at });
        // Talk answers what was asked last: a confirmation announced after the newest question binds the recording to
        // itself; otherwise it binds to the newest open question, and then its yes confirms nothing (2.6 review).
        const pending = announcedConfirms(v);
        const confirmLast = v.lastAsk?.kind === "confirm" && pending.includes(v.lastAsk.id) ? v.lastAsk.id : null;
        const q = confirmLast ? null : (v.open.at(-1)?.id ?? null);
        openWindow(c, key, event.at, q, false, v.approvals.at(-1) ?? null, confirmLast ? [confirmLast] : q === null ? pending : []);
      }
      break;
    }
    case "ear":
      if (event.ev.t === "voice.final") onFinal(c, event.at, event.ev.text);
      else if (event.ev.t === "voice.said") onSaid(c, event.at, event.ev.id);
      else if (event.ev.t === "voice.error") onVoiceError(c, event.ev.code, event.ev.message);
      break;
    case "key.hold":
      c.s = { ...c.s, held: event.held };
      break;
    case "approve.failed": {
      const v = c.s.sessions[event.session];
      if (v?.applying?.id !== event.approvalId) break;
      patch(c, event.session, { applying: null });
      notApplied(c, event.session, event.at);
      break;
    }
    case "tone.done":
      onToneDone(c, event.at, event.rid, event.ok);
      break;
    case "settings":
      onSettings(c, event.at, event.approvals, event.autoOpen, event.sendOthers === true);
      break;
    case "lock":
    case "sleep":
      c.s = { ...c.s, held: false };
      for (const key of Object.keys(c.s.sessions)) endMode(c, key, "mode.locked", TEXT[state.config.lang].locked, event.at);
      break;
    case "tick":
      onTick(c, event.at);
      break;
  }
  return { state: c.s, effects: c.out };
}
