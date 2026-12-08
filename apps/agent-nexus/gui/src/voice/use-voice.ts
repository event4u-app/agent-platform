/**
 * The window's hold on the ear: starts it on first use, feeds its lines through
 * the listening reducer, puts finals into the draft at the caret and decides
 * what happens after (insert, countdown, send). The draft stays the owner's: the
 * hook reads it and writes it only through the two callbacks it is given.
 */
import { useCallback, useEffect, useReducer, useRef } from "react";
import { voiceCommand, voiceStart, type VoiceStarted } from "./bridge.js";
import { voiceHub } from "./hub.js";
import { DEFAULT_AUTOSEND, decideSend, seenAt, stopsCountdown, type AutoSendSettings, type VoiceInput } from "./autosend.js";
import { elementState, initialListening, reduceListening, type ElementState, type ListeningInput, type ListeningState } from "./listening.js";
import { emptyUtterance, insertAtCaret, reduceUtterance, type Utterance } from "./merge.js";
import type { VoiceCommand, VoiceErrorCode, VoiceEvent, VoiceLang } from "./protocol.js";

export interface VoiceDeps {
  /** Starts (or finds) the ear; its lines come back through `onLine` and nowhere else. */
  start: (onLine: (e: VoiceEvent) => void) => Promise<VoiceStarted>;
  command: (c: VoiceCommand) => Promise<void>;
  /** Takes back what `start` subscribed; called when the hook unmounts. */
  release?: () => void;
}

/** Straight to Rust, bypassing the window's hub; the hook's default is the hub's dictation adapter. */
export const TAURI_VOICE: VoiceDeps = { start: voiceStart, command: voiceCommand };

export interface UseVoiceOptions {
  draft: () => { text: string; caret: number };
  setDraft: (text: string, caret: number) => void;
  /** Send `text` with `input` now: the countdown ran out, or an answer to an open question. */
  autoSend: (text: string, input: VoiceInput) => void;
  settings?: AutoSendSettings;
  openQuestion?: boolean;
  lang: VoiceLang;
  /** The chat the draft belongs to; an utterance started in one chat never lands in another. */
  session?: string | null;
  deps?: VoiceDeps;
  now?: () => number;
}

export interface VoiceHandle {
  state: ElementState;
  level: number;
  seconds: number;
  partial: string;
  /** Why the ear could not start or listen (`voice_unavailable`, an ear error code, …), or null. The next press tries again. */
  unavailable: string | null;
  /** Listening, held, latched or counting down: Esc belongs to the voice. */
  active: boolean;
  press: () => void;
  release: () => void;
  /** A key that reached the mic or the input; returns true when the voice used it. */
  key: (k: string) => boolean;
  done: () => void;
  /** Any typed key: stops a running countdown. */
  typed: () => void;
  draftChanged: (text: string) => void;
  /** The label for a send by key or button: the draft held spoken words; seen only when the latest had SEEN_MIN_MS on screen. Clears it. */
  takeInput: () => VoiceInput | null;
  /** Spoken words another path (conversation mode) put into the draft: they label the next send as voice, like a final of this mic. */
  inserted: (from: { start: number; engine: string }) => void;
}

interface Local {
  listening: ListeningState;
  utterance: Utterance;
  level: number;
  unavailable: string | null;
}

type Action = { type: "listening"; state: ListeningState } | { type: "utterance"; u: Utterance } | { type: "level"; level: number } | { type: "unavailable"; why: string | null };

function local(s: Local, a: Action): Local {
  switch (a.type) {
    case "listening":
      return { ...s, listening: a.state };
    case "utterance":
      return { ...s, utterance: a.u };
    case "level":
      return { ...s, level: a.level };
    case "unavailable":
      return { ...s, unavailable: a.why };
  }
}

const reason = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "voice_unavailable");

/** Ear errors after which the mic is closed: the element goes off and the next press starts over. */
const FATAL: ReadonlySet<VoiceErrorCode> = new Set(["owner_busy", "no_device", "no_model", "io"]);

/** How long a fresh ear may take to say its first state before the queued press goes ahead anyway. */
const FIRST_STATE_MS = 3000;

const OFF: VoiceEvent = { v: 1, t: "voice.state", state: "off" };
const ARMED: VoiceEvent = { v: 1, t: "voice.state", state: "armed" };

export function useVoice(o: UseVoiceOptions): VoiceHandle {
  const [s, dispatch] = useReducer(local, undefined, () => ({ listening: initialListening(o.lang), utterance: emptyUtterance, level: 0, unavailable: null }));
  const opts = useRef(o);
  opts.current = o;
  // The window's ear is shared with the conversation controller (hub.ts): by default the hook holds it as "dictation".
  const own = useRef<VoiceDeps | null>(null);
  const deps = o.deps ?? (own.current ??= voiceHub.dictation());
  const depsRef = useRef(deps);
  depsRef.current = deps;
  // Refs mirror the reducer state so that callbacks fired by ear lines and timers act on the latest.
  const ls = useRef(s.listening);
  const utt = useRef(s.utterance);
  const spoken = useRef<VoiceInput | null>(null);
  const spokenBefore = useRef<VoiceInput | null>(null);
  /** When the latest final went into the draft; a send sooner than SEEN_MIN_MS after it is not seen. */
  const insertedAt = useRef(0);
  const insertedBefore = useRef(0);
  // idle: the next press starts the ear · starting: voice_start in flight · awaiting: a fresh ear has not said its first state yet.
  const phase = useRef<"idle" | "starting" | "awaiting" | "ready">("idle");
  /** Bumped by every failure, so a start that answers after one is ignored. */
  const gen = useRef(0);
  const sawState = useRef(false);
  const firstState = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<ListeningInput[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countdownInput = useRef<VoiceInput | null>(null);
  /** The chat that was shown when the current utterance started. */
  const uttSession = useRef<string | null | undefined>(undefined);
  const mounted = useRef(true);

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    countdownInput.current = null;
  };

  const apply = (r: ReturnType<typeof reduceListening>) => {
    ls.current = r.state;
    dispatch({ type: "listening", state: r.state });
  };

  const fail = useCallback((why: string | null) => {
    gen.current += 1;
    phase.current = "idle";
    pending.current = [];
    if (firstState.current) clearTimeout(firstState.current);
    firstState.current = null;
    stopTimer();
    apply(reduceListening(ls.current, { type: "ear", event: OFF }));
    if (why) dispatch({ type: "unavailable", why });
  }, []);

  const step = useCallback(
    (input: ListeningInput) => {
      const r = reduceListening(ls.current, input);
      apply(r);
      for (const c of r.commands)
        void depsRef.current.command(c).catch((err: unknown) => {
          if (!mounted.current) return;
          const why = reason(err);
          // The ear is gone or not taking commands: start over on the next press.
          if (why === "voice_not_running") fail(null);
          else if (why !== "voice_bad_command") fail(why);
        });
      if (r.restore !== undefined) {
        opts.current.setDraft(r.restore, r.restore.length);
        spoken.current = spokenBefore.current;
        insertedAt.current = insertedBefore.current;
      }
      return r;
    },
    [fail],
  );

  const tick = useCallback((seconds: number) => {
    timer.current = setTimeout(() => {
      if (seconds > 1) {
        step({ type: "countdown", seconds: seconds - 1 });
        return tick(seconds - 1);
      }
      const input = countdownInput.current;
      stopTimer();
      step({ type: "key" });
      if (!input) return;
      spoken.current = null;
      opts.current.autoSend(opts.current.draft().text, input);
    }, 1000);
  }, [step]);

  const finishStart = useCallback(() => {
    if (firstState.current) clearTimeout(firstState.current);
    firstState.current = null;
    phase.current = "ready";
    // The ear opens its source on listen; until then its own state is off, which the element shows as ready.
    if (ls.current.ear === "off") step({ type: "ear", event: ARMED });
    const queued = pending.current;
    pending.current = [];
    for (const i of queued) step(i);
  }, [step]);

  const onLine = useCallback(
    (e: VoiceEvent) => {
      if (!mounted.current) return;
      if (e.t === "voice.error") {
        if (FATAL.has(e.code)) fail(e.code);
        return;
      }
      if (e.t === "voice.level") return dispatch({ type: "level", level: e.level });
      if (e.t === "voice.state") {
        sawState.current = true;
        if (e.state === "listening") dispatch({ type: "unavailable", why: null });
      }
      if (e.t === "voice.final" && uttSession.current !== undefined && uttSession.current !== (opts.current.session ?? null)) {
        utt.current = emptyUtterance;
        dispatch({ type: "utterance", u: emptyUtterance });
        apply(reduceListening(ls.current, { type: "ear", event: { ...e, text: "" } }));
        return;
      }
      if (e.t === "voice.partial" || e.t === "voice.final") {
        const u = reduceUtterance(utt.current, e);
        utt.current = u.utterance;
        dispatch({ type: "utterance", u: u.utterance });
      }
      if (e.t === "voice.final" && countdownInput.current && stopsCountdown({ kind: "speech", text: e.text })) {
        stopTimer();
        step({ type: "key" });
        return;
      }
      const r = step({ type: "ear", event: e });
      if (e.t === "voice.state" && phase.current === "awaiting") return finishStart();
      if (!r.insert) return;
      const { text, caret } = opts.current.draft();
      const put = insertAtCaret(text, caret, r.insert.text);
      opts.current.setDraft(put.text, put.caret);
      insertedAt.current = (opts.current.now ?? Date.now)();
      const d = decideSend({ text: r.insert.text, settings: opts.current.settings ?? DEFAULT_AUTOSEND, openQuestion: opts.current.openQuestion ?? false, start: r.insert.start, engine: r.insert.engine });
      spoken.current ??= d.input;
      if (d.action === "send-now") {
        const input = spoken.current;
        spoken.current = null;
        opts.current.autoSend(put.text, input);
      } else if (d.action === "countdown") {
        stopTimer();
        countdownInput.current = spoken.current;
        const seconds = Math.max(1, Math.ceil((d.countdownMs ?? 0) / 1000));
        step({ type: "countdown", seconds });
        tick(seconds);
      }
    },
    [step, tick, fail, finishStart],
  );

  const ensure = useCallback(() => {
    if (phase.current !== "idle") return;
    phase.current = "starting";
    sawState.current = false;
    const mine = gen.current;
    void (async () => {
      let started: VoiceStarted;
      try {
        started = await depsRef.current.start(onLine);
      } catch (err) {
        if (mounted.current && mine === gen.current) fail(reason(err));
        return;
      }
      if (!mounted.current || mine !== gen.current) return;
      // A fresh ear says its state first; acting before that line would let it undo the press.
      if (started.already || sawState.current) return finishStart();
      phase.current = "awaiting";
      firstState.current = setTimeout(() => phase.current === "awaiting" && mine === gen.current && finishStart(), FIRST_STATE_MS);
    })();
  }, [onLine, fail, finishStart]);

  useEffect(() => {
    if (ls.current.lang !== o.lang) step({ type: "lang", lang: o.lang });
  }, [o.lang, step]);

  // Another chat is shown: whatever was spoken for the last one is dropped, and no countdown sends into this one.
  const session = o.session ?? null;
  useEffect(() => {
    if (uttSession.current === undefined || uttSession.current === session) return;
    pending.current = [];
    stopTimer();
    step({ type: "abandon" });
    utt.current = emptyUtterance;
    dispatch({ type: "utterance", u: emptyUtterance });
  }, [session, step]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopTimer();
      // Its subscription is gone: a later press (a remount under StrictMode) subscribes again through start.
      if (own.current?.release) {
        own.current.release();
        phase.current = "idle";
      }
      if (firstState.current) clearTimeout(firstState.current);
    };
  }, []);

  const viaStart = (i: ListeningInput) => {
    // An ear that is off (never started, ended, or failed) is started again by a press.
    if (phase.current === "ready" && i.type === "press" && ls.current.ear === "off") phase.current = "idle";
    if (phase.current === "ready") return void step(i);
    if (phase.current === "idle" && i.type !== "press") return void step(i);
    pending.current.push(i);
    ensure();
  };

  const listening = s.listening;
  const active = listening.pressedAt !== null || listening.latched || listening.countdown !== null || ["listening", "pause", "writing"].includes(listening.ear);
  return {
    state: elementState(listening),
    level: s.level,
    seconds: listening.countdown?.seconds ?? 0,
    partial: s.utterance.partial,
    unavailable: s.unavailable,
    active,
    press: () => {
      stopTimer();
      spokenBefore.current = spoken.current;
      insertedBefore.current = insertedAt.current;
      uttSession.current = opts.current.session ?? null;
      viaStart({ type: "press", at: (opts.current.now ?? Date.now)(), draft: opts.current.draft().text });
    },
    release: () => viaStart({ type: "release", at: (opts.current.now ?? Date.now)() }),
    key: (k) => {
      // A press still waiting for the ear to start is part of what Esc takes back.
      if (k !== "Escape" || (!active && !pending.current.length)) return false;
      pending.current = [];
      stopTimer();
      step({ type: "esc" });
      utt.current = emptyUtterance;
      dispatch({ type: "utterance", u: emptyUtterance });
      return true;
    },
    done: () => void (phase.current === "ready" && step({ type: "done" })),
    typed: () => {
      if (!ls.current.countdown) return;
      stopTimer();
      step({ type: "key" });
    },
    draftChanged: (text) => {
      if (text === "") spoken.current = null;
    },
    takeInput: () => {
      const i = spoken.current;
      spoken.current = null;
      return i ? seenAt(i, insertedAt.current, (opts.current.now ?? Date.now)()) : null;
    },
    inserted: (from) => {
      insertedAt.current = (opts.current.now ?? Date.now)();
      spoken.current ??= { mode: "voice", seen: false, start: from.start, engine: from.engine };
    },
  };
}
