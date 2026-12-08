/**
 * The window's single hold on the ear. Rust keeps one sink per ear: a second
 * `voice_start` replaces the first channel, so the composer's dictation and the
 * conversation controller cannot each start their own. The hub starts it once
 * and hands its lines on.
 *
 * Words go only to the owner whose `listen` started the utterance: `voice.partial`
 * and `voice.final` reach that owner and nobody else, and the utterance's end
 * ends the ownership. The ear ignores a `listen` while an utterance runs, so
 * from the moment a listen is sent until the utterance ends (final, `armed`,
 * `off`, `muted`) a listen from the other owner is refused with
 * `VOICE_IN_USE` and its stop or cancel is not sent. A final nobody asked for
 * reaches nobody. Every other line (state, level, said, wake, error) goes to all.
 *
 * Way out: when the last subscriber leaves, the hub stops the ear, which closes
 * the microphone; the next start begins afresh once that stop is through.
 */
import { voiceCommand, voiceStart, voiceStop, type VoiceStarted } from "./bridge.js";
import type { VoiceCommand, VoiceErrorCode, VoiceEvent } from "./protocol.js";
import type { VoiceDeps } from "./use-voice.js";

export type VoiceOwner = "dictation" | "conversation";

/** A `listen` refused because the other owner's utterance holds the ear. */
export const VOICE_IN_USE = "voice_in_use";

export interface EarIO {
  start: (onLine: (e: VoiceEvent) => void) => Promise<VoiceStarted>;
  command: (c: VoiceCommand) => Promise<void>;
  /** Ends the ear and closes its source; called when nobody holds it any more. */
  stop?: () => Promise<void>;
}

export interface Hub {
  /** Hear the ear's lines as `owner`; returns the unsubscribe. */
  subscribe: (owner: VoiceOwner, fn: (e: VoiceEvent) => void) => () => void;
  /** Starts the ear, or joins the start already made; `already` is true for every caller but the one that started it. */
  ensure: () => Promise<VoiceStarted>;
  /** One command on behalf of `owner`; a `listen` makes `owner` the one the next words go to, or fails with `VOICE_IN_USE` while the other owner's utterance runs. */
  command: (owner: VoiceOwner, c: VoiceCommand) => Promise<void>;
  listenOwner: () => VoiceOwner | null;
  /** A `VoiceDeps` for the composer's dictation; `release` takes its subscription back. */
  dictation: () => VoiceDeps & { release: () => void };
}

/** Ear errors after which the ear may be gone: the next start goes to Rust again. */
const FATAL: ReadonlySet<VoiceErrorCode> = new Set(["owner_busy", "no_device", "no_model", "io"]);

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : "");

export function createHub(io: EarIO): Hub {
  const subs = new Set<{ owner: VoiceOwner; fn: (e: VoiceEvent) => void }>();
  let started: Promise<VoiceStarted> | null = null;
  let stopping: Promise<void> | null = null;
  let owner: VoiceOwner | null = null;
  // pending: a listen was sent and the ear has not said `listening` yet.
  let utt: "none" | "pending" | "active" = "none";

  const free = () => {
    owner = null;
    utt = "none";
  };

  const fanout = (e: VoiceEvent) => {
    if (e.t === "voice.partial" || e.t === "voice.final") {
      const to = owner;
      if (e.t === "voice.final") free();
      if (to === null) return;
      for (const s of [...subs]) if (s.owner === to) s.fn(e);
      return;
    }
    if (e.t === "voice.state") {
      if (e.state === "listening" || e.state === "pause" || e.state === "writing") {
        if (owner !== null) utt = "active";
      } else if (e.state === "off" || e.state === "muted") free();
      // A listen that opens the source says `armed` before `listening`: only a running utterance ends on it.
      else if (e.state === "armed" && utt === "active") free();
    }
    if (e.t === "voice.error" && FATAL.has(e.code)) {
      started = null;
      free();
    }
    for (const s of [...subs]) s.fn(e);
  };

  const close = () => {
    const was = started;
    started = null;
    free();
    if (!was || !io.stop) return;
    // Rust's voice_stop waits for a voice_start still in flight (both take the ear's slot), so stopping need not wait on `was`.
    const stop = io.stop;
    const p: Promise<void> = (async () => {
      try {
        await stop();
      } catch {
        // A failed stop leaves nothing to undo: the next start goes to Rust again either way.
      }
    })().finally(() => {
      if (stopping === p) stopping = null;
    });
    stopping = p;
  };

  const subscribe = (o: VoiceOwner, fn: (e: VoiceEvent) => void) => {
    const entry = { owner: o, fn };
    subs.add(entry);
    return () => {
      if (!subs.delete(entry) || subs.size) return;
      close();
    };
  };

  const ensure = () => {
    if (started) return started.then((r) => ({ ...r, already: true }));
    const p = stopping ? stopping.then(() => io.start(fanout)) : io.start(fanout);
    started = p;
    p.catch(() => {
      if (started === p) started = null;
    });
    return p;
  };

  const taken = (o: VoiceOwner) => owner !== null && owner !== o && utt !== "none";

  const command = async (o: VoiceOwner, c: VoiceCommand) => {
    let claimed = false;
    if (c.cmd === "listen") {
      if (taken(o)) throw new Error(VOICE_IN_USE);
      if (utt === "none") {
        owner = o;
        utt = "pending";
        claimed = true;
      }
    } else if ((c.cmd === "stop" || c.cmd === "cancel") && taken(o)) return;
    try {
      await io.command(c);
    } catch (err) {
      if (claimed && owner === o && utt === "pending") free();
      if (message(err) === "voice_not_running") started = null;
      throw err;
    }
  };

  const dictation = () => {
    let off: (() => void) | null = null;
    return {
      start: (onLine: (e: VoiceEvent) => void) => {
        off?.();
        off = subscribe("dictation", onLine);
        return ensure();
      },
      command: (c: VoiceCommand) => command("dictation", c),
      release: () => {
        off?.();
        off = null;
      },
    };
  };

  return { subscribe, ensure, command, listenOwner: () => owner, dictation };
}

/** The window's hub over the real ear. */
export const voiceHub: Hub = createHub({ start: (cb) => voiceStart(cb), command: (c) => voiceCommand(c), stop: () => voiceStop() });
