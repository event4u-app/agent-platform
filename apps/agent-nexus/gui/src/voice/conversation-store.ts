/**
 * The window's conversation controller: drives the pure reducer
 * (`src/voice/conversation.ts`) with the open chat's live session lines and the
 * ear's lines, and carries out what it asks for. One per window, because one
 * ChatView is reused across chat tabs: which sessions are in conversation mode
 * belongs to the window, not to a component.
 *
 * Spoken words never send anything to the open chat (D4): dictation goes into the composer at the
 * caret and stays there; another listed session gets text only behind `sendOthers`, after the
 * reducer named it and a heard yes (2.6); an answer reaches only the open chat's question it is
 * bound to; an interrupt only follows the reducer's spoken confirmation (D6).
 * An approval is allowed once by voice only as the voice settings allow it
 * (3.7, OQ-V3, off by default), only through the open chat's own bridge and
 * bound to the approval that was read out; never "always".
 *
 * The voice settings are read when a mode turns on, when an approval arrives and
 * when Talk is pressed, and Settings › Voice hands a change over at once; a
 * window that cannot read them treats every setting as off.
 *
 * A hidden or unloading window counts as locked (the webview sees no OS lock or
 * sleep), and so does a gap in the ticks longer than SLEEP_GAP_MS (a suspend the
 * document never reported): the reducer ends every mode and drops every
 * confirmation and self-open still waiting.
 *
 * Way out: with no session in conversation mode the tick stops, the lock watch is
 * removed and the ear subscription is given back.
 */
import { useSyncExternalStore } from "react";
import {
  initialConversation,
  proseQuestion,
  step,
  type ConversationDeps,
  type ConversationEvent,
  type ConversationLine,
  type ConversationState,
  type Effect,
  type SendResult,
  type StatusSession,
} from "../../../src/voice/conversation.js";
import { parseCommand } from "../../../src/voice/grammar.js";
import { selectOption } from "../../../src/voice/options.js";
import { pickTarget } from "../../../src/voice/target.js";
import { parseQuietHours, type QuietHours } from "../quiet-hours.js";
import * as ipc from "../ipc.js";
import { getLang } from "../i18n/index.js";
import type { AsEvent } from "../v3/timeline.js";
import { voiceTone } from "./bridge.js";
import { VOICE_IN_USE, voiceHub, type Hub } from "./hub.js";
import type { VoiceCommand, VoiceEvent, VoiceLang } from "./protocol.js";

/** The chat shown in the window: the only one whose bridge voice may reach. */
export interface OpenChat {
  key: string;
  name: string;
  answer: (id: string, answers: Record<string, string>) => void;
  interrupt: () => void;
  /** Puts text at the composer's caret; false when no composer took it. Never sends. `from` is the utterance it was heard in. */
  insert: (text: string, from?: SpokenFrom) => boolean;
  /**
   * Allows the approval `id` once through this chat's bridge (3.7); never "always". Absent: nothing is approved here.
   * Settles false when the command did not reach the bridge; "allowed once" is said only on the bridge's resolution.
   */
  approve?: (id: string) => void | Promise<boolean>;
}

/** The utterance spoken words came from: a send of them from the composer is labelled as voice. */
export interface SpokenFrom {
  start: number;
  engine: string;
}

export interface ConversationIO {
  hub: Hub;
  voiceStart: typeof ipc.voiceStart;
  /** `voice send` into a running session (2.6). Absent: `ipc.voiceSend`. */
  voiceSend?: typeof ipc.voiceSend;
  quietHours: () => Promise<string | null>;
  now: () => number;
  lang: () => VoiceLang;
  tickMs?: number;
  /** Calls `onLock` when the screen locks or sleeps, as far as the window can tell; returns the removal. */
  lockSignals?: (onLock: () => void) => () => void;
  /** The sessions the window lists, read when a status question is asked (D5: no model, no new process). Absent: none. */
  sessions?: () => readonly StatusSession[];
  /** The voice settings (`voice settings --json`). Absent or failing: every setting is off. */
  voiceSettings?: () => Promise<Pick<ipc.VoiceSettings, "approvals" | "selfOpen" | "sendOthers">>;
  /** The short tone before the mic opens by itself (OQ-V6); settles once it played to its end, fails when none played. Absent: none plays, so the mic never opens by itself. */
  tone?: () => Promise<void>;
}

/** A tick that comes this much later than the one before means the computer slept (or the window was frozen). */
export const SLEEP_GAP_MS = 30_000;

/** What the controller reads from the voice settings; anything unknown is off. */
const SETTINGS_OFF = { approvals: "off", selfOpen: false, sendOthers: false } as const satisfies Pick<ipc.VoiceSettings, "approvals" | "selfOpen" | "sendOthers">;

/** The tone before the mic opens by itself, played by the app (voice_tone) to its end; it fails when no tone played, and then the mic stays closed. */
export function playTone(): Promise<void> {
  return voiceTone();
}

/** A session row as the window lists it, as far as a status answer reads it. */
export interface ListedSession {
  key: string;
  title: string;
  state: string;
  needsYou: boolean;
}

/** The row as a status answer reads it: waiting for the person, working, or neither. Pure. */
export function statusSession(r: ListedSession): StatusSession {
  const working = r.state === "working";
  const state = working ? "working" : r.needsYou || r.state === "needs-you" || r.state === "waiting" ? "waiting" : "idle";
  return working && r.needsYou ? { key: r.key, name: r.title, state, needsYou: true } : { key: r.key, name: r.title, state };
}

const NONE: readonly StatusSession[] = [];
let listed: () => readonly StatusSession[] = () => NONE;

/** What the window's controller reads for a status answer. */
export const windowSessions = (): readonly StatusSession[] => listed();

/** The window hands over its session list; returns the removal, after which none is known. */
export function provideWindowSessions(read: () => readonly StatusSession[]): () => void {
  listed = read;
  return () => {
    if (listed === read) listed = () => NONE;
  };
}

/** The lock and sleep the webview can observe: the document turns hidden, or the page goes away. */
export function pageHidden(doc: Document, win: Window): (onLock: () => void) => () => void {
  return (onLock) => {
    const vis = () => {
      if (doc.visibilityState === "hidden") onLock();
    };
    doc.addEventListener("visibilitychange", vis);
    win.addEventListener("pagehide", onLock);
    return () => {
      doc.removeEventListener("visibilitychange", vis);
      win.removeEventListener("pagehide", onLock);
    };
  };
}

/** What an announced start would start: shown in the window, because a speaker leaves the folder out of the speech. */
export interface StartDetail {
  agent: string;
  project: string;
  folder: string;
  account: string;
}

export interface ConversationNote {
  session: string | null;
  code: string;
  /** What the note names beside its code (session names a speaker leaves out). */
  params?: Record<string, string>;
  /** Only on `start.announced`: the session that "yes" would start. */
  start?: StartDetail;
}

export interface ConversationSnapshot {
  state: ConversationState;
  note: ConversationNote | null;
}

/** The session event as the reducer reads it, or null for every other kind. Pure. */
export function lineOf(e: AsEvent): ConversationLine | null {
  switch (e.t) {
    case "question.requested":
      return { t: e.t, id: e.id, ...(e.toolId ? { toolId: e.toolId } : {}), questions: e.questions };
    case "question.resolved":
      return { t: e.t, id: e.id, answers: e.answers };
    case "approval.requested":
      return { t: e.t, id: e.id, tool: e.tool, summary: e.summary };
    case "approval.resolved":
      return { t: e.t, id: e.id, decision: e.decision };
    case "turn":
      return { t: e.t, id: e.id };
    case "turn.end":
      return { t: e.t, ok: e.ok, durationMs: e.durationMs, costUsd: e.costUsd };
    case "error":
      return { t: e.t, message: e.message };
    default:
      return null;
  }
}

/** The last assistant message of the turn that ends at index `end`, or null. Pure. */
export function lastAssistant(events: readonly AsEvent[], end: number): { id: string; text: string } | null {
  for (let i = end - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.t === "turn") return null;
    if (e.t === "message" && e.role === "assistant") return { id: e.id, text: e.text };
  }
  return null;
}

/** The whole day: nothing is spoken. Used until the quiet-hours window is known, and when reading it failed. */
export const SILENT: QuietHours = { start: 0, end: 24 * 60 };

const why = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : "failed");

export function createConversation(io: ConversationIO) {
  const fresh = () => initialConversation({ lang: io.lang(), output: "speaker", autoOpen: false, quiet: SILENT });
  let state = fresh();
  /** Which quiet-hours query is the current one: an older answer arriving late is dropped. */
  // Per session: the latest setMode for a key supersedes its pending turn-on; other keys are untouched.
  const quietAsk = new Map<string, number>();
  let quietSeq = 0;
  let note: ConversationNote | null = null;
  let snap: ConversationSnapshot = { state, note };
  let open: OpenChat | null = null;
  /** The start result being fed to the reducer right now: its `start.announced` note carries what it names. */
  let feeding: ipc.VoiceStartResult | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let off: (() => void) | null = null;
  let unwatch: (() => void) | null = null;
  /** The final being fed to the reducer right now: a dictation it yields carries where it was heard. */
  let hearing: SpokenFrom | null = null;
  /** Which settings read is the current one: an older answer arriving late is dropped. */
  let settingsAsk = 0;
  const listeners = new Set<() => void>();

  // Through the reducer: turning selfOpen off also cancels a self-open still to come and a self-opened recording.
  const applySettings = (v: Pick<ipc.VoiceSettings, "approvals" | "selfOpen"> & Partial<Pick<ipc.VoiceSettings, "sendOthers">>) => {
    const approvals = v.approvals === "key-held" || v.approvals === "allowed" ? v.approvals : "off";
    api.dispatch({ t: "settings", at: io.now(), approvals, autoOpen: v.selfOpen === true, sendOthers: v.sendOthers === true });
  };
  /** Reads the voice settings again; until the answer the last known ones stand, and a failure means all off. */
  const refreshSettings = () => {
    const ask = ++settingsAsk;
    if (!io.voiceSettings) return applySettings(SETTINGS_OFF);
    void io.voiceSettings().then(
      (v) => ask === settingsAsk && applySettings(v),
      () => ask === settingsAsk && applySettings(SETTINGS_OFF),
    );
  };

  const deps: ConversationDeps = {
    parse: parseCommand,
    select: selectOption,
    // Only the open chat is known to the window: a spoken name resolves against it alone.
    resolveTarget: (spoken) => {
      if (!open) return null;
      const pick = pickTarget(spoken, { sessions: [{ key: open.key, name: open.name, project: "", waiting: false }], openKey: open.key });
      return "target" in pick && pick.target === open.key ? { key: open.key, name: open.name } : null;
    },
    sessions: () => io.sessions?.() ?? NONE,
    canApprove: (session) => open?.key === session && !!open.approve,
    // A send (2.6) resolves against the sessions the window lists, plus the open chat (which gets the composer).
    resolveSendTarget: (spoken) => {
      const listedNow = io.sessions?.() ?? NONE;
      const all = open && !listedNow.some((x) => x.key === open!.key) ? [...listedNow, { key: open.key, name: open.name, state: "idle" as const }] : listedNow;
      const pick = pickTarget(spoken, { sessions: all.map((x) => ({ key: x.key, name: x.name, project: "", waiting: x.state === "waiting" || x.needsYou === true })) });
      if ("target" in pick) return { key: pick.target, name: all.find((x) => x.key === pick.target)!.name };
      if ("ask" in pick) return { ask: pick.ask.map((k) => all.find((x) => x.key === k)!.name) };
      return null;
    },
  };

  const publish = () => {
    snap = { state, note };
    for (const l of [...listeners]) l();
  };

  const anyOn = () => Object.values(state.sessions).some((v) => v.on);

  const hear = (e: VoiceEvent) => {
    // An error line too: the reducer reads it to know a speech failed (an announcement nobody heard is not confirmable).
    // A final is fed with the utterance it came from, so a dictation it yields keeps its voice label in the composer.
    if (e.t === "voice.final") {
      hearing = { start: e.start, engine: e.engine };
      try {
        api.dispatch({ t: "ear", at: io.now(), ev: e });
      } finally {
        hearing = null;
      }
    } else if (e.t === "voice.said" || e.t === "voice.error") api.dispatch({ t: "ear", at: io.now(), ev: e });
  };

  /** When the last tick ran; a tick much later than that is a sleep the document never reported. */
  let lastTick: number | null = null;
  const tick = () => {
    const at = io.now();
    const slept = lastTick !== null && at - lastTick > SLEEP_GAP_MS;
    lastTick = at;
    // Before anything else on this tick: a self-open scheduled before the sleep must never fire after it.
    if (slept) api.dispatch({ t: "sleep", at });
    if (timer) api.dispatch({ t: "tick", at });
  };

  /** Tick and ear subscription exist exactly while some session is in conversation mode. */
  const reconcile = () => {
    if (anyOn()) {
      if (!off) {
        off = io.hub.subscribe("conversation", hear);
        void io.hub.ensure().catch(() => {
          note = { session: null, code: "ear.unavailable" };
          publish();
        });
      }
      if (!timer && (io.tickMs ?? 250) > 0) {
        lastTick = io.now();
        timer = setInterval(tick, io.tickMs ?? 250);
      }
      if (!unwatch && io.lockSignals) unwatch = io.lockSignals(() => api.dispatch({ t: "lock", at: io.now() }));
    } else {
      if (timer) clearInterval(timer);
      timer = null;
      lastTick = null;
      unwatch?.();
      unwatch = null;
      off?.();
      off = null;
    }
  };

  const ear = (cmd: VoiceCommand) => {
    if (cmd.cmd !== "listen") return void io.hub.command("conversation", cmd).catch(() => {});
    // A refused listen (dictation is recording) is said in the window, never swallowed.
    const who = state.window?.session ?? state.focus;
    const unavailable = (err: unknown) => {
      note = { session: who, code: why(err) === VOICE_IN_USE ? "voice.busy" : "ear.unavailable" };
      publish();
    };
    // Talk starts the ear when it is gone (cheap when it runs); the listen itself goes out now, so it claims the ear at once.
    const started = io.hub.ensure();
    started.catch(() => {});
    void io.hub.command("conversation", cmd).catch((err: unknown) => {
      if (why(err) !== "voice_not_running") return unavailable(err);
      // The ear exited unseen: start it again and listen once more.
      const again = () => io.hub.ensure();
      void started
        .then(again, again)
        .then(() => io.hub.command("conversation", cmd))
        .catch(unavailable);
    });
  };

  const notOpen = (session: string) => (note = { session, code: "voice.not_open" });

  const run = (effects: Effect[]) => {
    for (const e of effects) {
      switch (e.kind) {
        case "ear":
          ear(e.cmd as VoiceCommand);
          break;
        case "note": {
          const r = e.code === "start.announced" ? feeding : null;
          note = r
            ? { session: e.session, code: e.code, start: { agent: r.agent ?? "", project: r.project?.name ?? "", folder: r.folder ?? "", account: r.account ?? "" } }
            : { session: e.session, code: e.code, ...(e.params ? { params: e.params } : {}) };
          break;
        }
        case "answer":
          if (open?.key === e.session) open.answer(e.questionId, { [e.question]: e.option });
          else notOpen(e.session);
          break;
        case "interrupt":
          if (open?.key === e.session) open.interrupt();
          else notOpen(e.session);
          break;
        case "approve": {
          // Only the open chat's own bridge carries an allow-once, bound to the approval id the reducer read out.
          // A command that did not reach the bridge is reported back, so the person never hears it was allowed.
          const { session, approvalId } = e;
          const failed = () => api.dispatch({ t: "approve.failed", session, at: io.now(), approvalId });
          let sent: void | Promise<boolean> | false = false;
          if (open?.key === session && open.approve) {
            try {
              sent = open.approve(approvalId);
            } catch {
              sent = false;
            }
          } else notOpen(session);
          void Promise.resolve(sent).then((ok) => ok === false && failed(), failed);
          break;
        }
        case "tone": {
          // The mic opens only once the tone played to its end; no tone, no self-opened mic.
          const { rid } = e;
          const done = (ok: boolean) => api.dispatch({ t: "tone.done", at: io.now(), rid, ok });
          if (!io.tone) {
            void Promise.resolve().then(() => done(false));
            break;
          }
          let played: Promise<void>;
          try {
            played = io.tone();
          } catch (err) {
            played = Promise.reject(err);
          }
          void Promise.resolve(played).then(
            () => done(true),
            () => done(false),
          );
          break;
        }
        case "dictation":
          if (open?.key !== e.session || !open.insert(e.text, ...(hearing ? [hearing] : []))) notOpen(e.session);
          break;
        case "command":
          ear({ cmd: "mute", on: e.command.on });
          break;
        case "send": {
          // Once per confirmed request; `rid` goes back with the answer, and only the CLI's answer is told.
          // `sendOthers` is read again after the yes: turned off elsewhere (or unreadable), nothing is sent.
          const { session, rid, target, text } = e;
          const send = io.voiceSend ?? ipc.voiceSend;
          const ask = ++settingsAsk;
          const read: Promise<Pick<ipc.VoiceSettings, "approvals" | "selfOpen" | "sendOthers">> = io.voiceSettings
            ? io.voiceSettings().catch(() => SETTINGS_OFF)
            : Promise.resolve(SETTINGS_OFF);
          void read
            .then((v): Promise<SendResult> | SendResult => {
              if (ask === settingsAsk) applySettings(v);
              if (v.sendOthers !== true) return { status: "off", via: null };
              let call: Promise<ipc.VoiceSendResult>;
              try {
                call = send(target, text);
              } catch (err) {
                call = Promise.reject(err);
              }
              return call.then(
                (r): SendResult => ({ status: r.status, via: r.via, reason: r.reason }),
                (err: unknown): SendResult => (err instanceof ipc.CliLacksCommand ? { status: "unsupported", via: null } : { status: "failed", via: null, reason: why(err) }),
              );
            })
            .then((result) => api.dispatch({ t: "send.result", session, at: io.now(), rid, result }));
          break;
        }
        case "start": {
          // `rid` goes back with the result: a late answer to an older start is never taken for a newer one.
          const { session, rid, project, agent, prompt, confirm } = e;
          void io
            .voiceStart({ project, prompt, ...(agent ? { agent } : {}), ...(confirm ? { confirm } : {}) })
            .catch((err: unknown): ipc.VoiceStartResult => ({ status: "failed", reason: why(err) }))
            .then((result) => {
              feeding = result;
              try {
                api.dispatch({ t: "start.result", session, at: io.now(), rid, result });
              } finally {
                feeding = null;
              }
            });
          break;
        }
      }
    }
  };

  const api = {
    dispatch(event: ConversationEvent): void {
      const r = step(state, event, deps);
      state = r.state;
      run(r.effects);
      reconcile();
      publish();
    },
    setMode(key: string, name: string, on: boolean): void {
      const ask = ++quietSeq;
      quietAsk.set(key, ask);
      if (!on) {
        api.dispatch({ t: "mode", session: key, name, on, at: io.now() });
        return;
      }
      // Fail-closed: the mode turns on only once the quiet-hours window is known, so nothing it says
      // (a still-open question read out again) is spoken against an unknown window. A query that fails
      // turns it on silent and says so. A later setMode for any key supersedes a pending one.
      state = { ...state, config: { ...state.config, lang: io.lang(), quiet: SILENT } };
      refreshSettings();
      void io
        .quietHours()
        .then(
          (w) => {
            if (quietAsk.get(key) !== ask) return;
            state = { ...state, config: { ...state.config, quiet: parseQuietHours(w) } };
            api.dispatch({ t: "mode", session: key, name, on, at: io.now() });
          },
          () => {
            if (quietAsk.get(key) !== ask) return;
            api.dispatch({ t: "mode", session: key, name, on, at: io.now() });
            note = { session: key, code: "quiet.unknown" };
            publish();
          },
        );
    },
    /** The owner opens the mic by key; nothing happens outside conversation mode. */
    speak(key: string): void {
      if (api.isOn(key)) refreshSettings();
      api.dispatch({ t: "key.open", at: io.now(), session: key });
    },
    /** Talk is held down (true) or let go: with approvals `key-held`, allow once applies only while it is down. */
    hold(held: boolean): void {
      api.dispatch({ t: "key.hold", at: io.now(), held });
    },
    /** Settings › Voice changed them: they count from now on. */
    voiceSettings(v: Pick<ipc.VoiceSettings, "approvals" | "selfOpen"> & Partial<Pick<ipc.VoiceSettings, "sendOthers">>): void {
      settingsAsk++;
      applySettings(v);
      publish();
    },
    line(key: string, line: ConversationLine): void {
      api.dispatch({ t: "line", session: key, at: io.now(), line });
      // A change made elsewhere (the CLI) counts from the next approval on.
      if (line.t === "approval.requested" && api.isOn(key)) refreshSettings();
    },
    prose(key: string, id: string, text: string): void {
      api.dispatch({ t: "prose", session: key, at: io.now(), id, text });
    },
    /** The chat's bridge closed or started again: its mode ends and everything kept for it goes, so nothing from the old bridge is announced again. */
    forget(key: string): void {
      // A turn-on still waiting for quiet hours is dropped with the chat.
      quietAsk.delete(key);
      if (!state.sessions[key]) return;
      if (state.sessions[key].on) api.dispatch({ t: "mode", session: key, on: false, at: io.now() });
      api.dispatch({ t: "session.gone", session: key, at: io.now() });
    },
    /** The chat now shown; returns the detach. */
    attach(chat: OpenChat): () => void {
      open = chat;
      return () => {
        if (open === chat) open = null;
      };
    },
    isOn(key: string): boolean {
      return !!state.sessions[key]?.on;
    },
    snapshot(): ConversationSnapshot {
      return snap;
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    /** Everything off and forgotten (tests, and a window that goes away). */
    reset(): void {
      quietAsk.clear();
      settingsAsk++;
      state = fresh();
      note = null;
      open = null;
      reconcile();
      publish();
    },
  };
  return api;
}

export type Conversation = ReturnType<typeof createConversation>;

/** The window's controller. */
export const conversation: Conversation = createConversation({
  hub: voiceHub,
  voiceStart: (o) => ipc.voiceStart(o),
  voiceSend: (key, text) => ipc.voiceSend(key, text),
  quietHours: () => ipc.getQuietHours(),
  now: () => Date.now(),
  lang: getLang,
  sessions: windowSessions,
  voiceSettings: () => ipc.voiceSettings(),
  tone: playTone,
  lockSignals: typeof document === "undefined" ? undefined : pageHidden(document, window),
});

/** Re-renders the caller when the controller changes. */
export function useConversation(c: Conversation = conversation): ConversationSnapshot {
  return useSyncExternalStore(c.subscribe, c.snapshot, c.snapshot);
}

/** Feeds the chat lines that arrive live (never history) to the controller; at a turn's end, a prose question with numbered options. */
export function feedLive(c: Conversation, key: string, events: readonly AsEvent[], fresh: readonly number[], stale: ReadonlySet<string>): void {
  for (const i of fresh) {
    const e = events[i]!;
    if ((e.t === "question.requested" || e.t === "approval.requested") && stale.has(e.id)) continue;
    const line = lineOf(e);
    if (!line) continue;
    c.line(key, line);
    if (e.t !== "turn.end") continue;
    const last = lastAssistant(events, i);
    if (last && proseQuestion(last.text)) c.prose(key, last.id, last.text);
  }
}
