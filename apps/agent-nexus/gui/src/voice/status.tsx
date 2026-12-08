/**
 * The mic element as the tray and the pet show it: the same tones, icon and
 * texts as `Mic`, read from the ear's own state lines. Neither surface starts or
 * drives listening, and neither can open the mic: the tray may only mute.
 */
import { useEffect, useState } from "react";
import { MicOff } from "lucide-react";
import { t } from "../i18n/index.js";
import { onVoiceLine, voiceMute, voiceState } from "./bridge.js";
import { MIC_TONES, micText, type MicState } from "./mic.js";
import type { VoiceState } from "./protocol.js";

/** The ear's state: the last one Rust saw when this window opened, then as its lines say it; null before the ear's first. */
export function useEarState(): VoiceState | null {
  const [state, setState] = useState<VoiceState | null>(null);
  useEffect(() => {
    let off: (() => void) | null = null;
    let gone = false;
    // A line heard while the read is in flight is newer than what the read returns.
    let heard = false;
    onVoiceLine((e) => {
      // The bridge already passes states only; this window takes nothing else whatever reaches it.
      if (e.t !== "voice.state") return;
      heard = true;
      setState(e.state);
    }).then(
      (u) => (gone ? u() : (off = u)),
      () => {},
    );
    voiceState().then(
      (s) => !gone && !heard && s !== null && setState(s),
      () => {},
    );
    return () => {
      gone = true;
      off?.();
    };
  }, []);
  return state;
}

export function VoiceBadge({ state }: { state: MicState }) {
  const { cls, icon: Icon } = MIC_TONES[state];
  return (
    <span role="status" data-mic-state={state} className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-xs ${cls}`}>
      <Icon className="size-4" aria-hidden />
      {micText(state)}
    </span>
  );
}

export function TrayVoice() {
  const state = useEarState();
  if (!state) return null;
  // Unmuting reopens the mic, which only the main window may do.
  const canMute = state !== "muted" && state !== "off";
  return (
    <div className="flex items-center gap-2 px-3 py-2" data-tray-voice="">
      <VoiceBadge state={state} />
      {canMute && (
        <button type="button" onClick={() => void voiceMute().catch(() => {})} className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg border border-ac-line2 px-2 text-xs text-ac-soft hover:bg-ac-raise">
          <MicOff className="size-3.5" aria-hidden />
          {t("voice.mute")}
        </button>
      )}
    </div>
  );
}
