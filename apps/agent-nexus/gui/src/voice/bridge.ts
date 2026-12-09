/**
 * The webview's side of the ear: typed wrappers over the voice commands and the
 * two ways its lines arrive. The webview never names a binary or a path and
 * never sees audio; Rust starts the ear and passes on its event lines.
 *
 * The main window hears the ear only over the channel it hands to `voice_start`:
 * only Rust can write to it. The `voice://line` event carries only the ear's
 * state, to the tray and the pet; any window may emit that name, and any
 * untargeted listener hears it, so it carries no words and is only displayed.
 */
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { encodeVoiceCommand, parseVoiceEvent, VOICE_STATES, type VoiceCommand, type VoiceEvent, type VoiceState } from "./protocol";

export const VOICE_LINE_EVENT = "voice://line";

export interface VoiceStarted {
  pid: number;
  /** True when an ear was already running and this call changed nothing. */
  already: boolean;
  /** Lines the app dropped because they failed its check. */
  dropped: number;
}

function checked(payload: unknown): VoiceEvent | null {
  let line: string;
  if (typeof payload === "string") line = payload;
  else if (typeof payload === "object" && payload !== null) line = JSON.stringify(payload);
  else return null;
  const e = parseVoiceEvent(line);
  return "error" in e ? null : e;
}

/**
 * Starts the ear, or returns the one that runs, and from now on hands its lines
 * to `onLine`. Fails with `voice_unavailable` when the app has no ear.
 */
export function voiceStart(onLine: (e: VoiceEvent) => void): Promise<VoiceStarted> {
  const ch = new Channel<unknown>();
  ch.onmessage = (m) => {
    const e = checked(m);
    if (e) onLine(e);
  };
  return invoke<VoiceStarted>("voice_start", { onLine: ch });
}

/** One command to the ear. `quit` is not one of them: the ear stops only through `voiceStop`. */
export async function voiceCommand(cmd: VoiceCommand): Promise<void> {
  if (cmd.cmd === "quit") throw new Error("quit goes through voice_stop");
  // Same check Rust repeats; a bad command fails here without a round trip.
  encodeVoiceCommand(cmd);
  await invoke("voice_command", { cmd });
}

/** Closes the mic. It cannot open it: unmuting is `voiceCommand({cmd:"mute",on:false})`, main window only. */
export async function voiceMute(): Promise<void> {
  await invoke("voice_mute");
}

/** The ear's last state as Rust saw it, or null before its first line. */
export async function voiceState(): Promise<VoiceState | null> {
  const s = await invoke<unknown>("voice_state");
  return typeof s === "string" && (VOICE_STATES as readonly string[]).includes(s) ? (s as VoiceState) : null;
}

/** The tone before the mic opens by itself (OQ-V6), played by the app to its end: the webview has no audio API. Rejects when no tone played (no sound, no player, not macOS). */
export async function voiceTone(): Promise<void> {
  await invoke("voice_tone");
}

export async function voiceStop(): Promise<void> {
  await invoke("voice_stop");
}

/**
 * Display only (tray, pet): calls `cb` with each state line that passes the
 * contract check; returns the unlisten. Rust sends nothing else on this event,
 * and anything else arriving under its name was forged, so it is dropped.
 */
export function onVoiceLine(cb: (e: Extract<VoiceEvent, { t: "voice.state" }>) => void): Promise<() => void> {
  return listen<unknown>(VOICE_LINE_EVENT, ({ payload }) => {
    const e = checked(payload);
    if (e?.t === "voice.state") cb(e);
  });
}
