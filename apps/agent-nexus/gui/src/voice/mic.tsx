/**
 * The one mic element (one state vocabulary and one set of colours in the
 * composer, question card, tray and pet). Presentational: the owner feeds it the
 * state from `listening.ts` and the level from `voice.level`.
 */
import { useRef } from "react";
import { AudioLines, Mic as MicIcon, MicOff, Pause, PenLine, Send, Volume2, type LucideIcon } from "lucide-react";
import { t, tp, type TKey } from "../i18n/index.js";
import type { ElementState } from "./listening.js";

export const MIC_STATES = ["off", "muted", "armed", "listening", "pause", "writing", "sending-in", "speaking"] as const satisfies readonly ElementState[];
export type MicState = ElementState;

type Tone = "muted" | "brand" | "ok" | "info" | "warn";

/** State → icon, tone and classes: the single source of how each state looks. */
export const MIC_TONES: Record<MicState, { tone: Tone; cls: string; icon: LucideIcon }> = {
  off: { tone: "muted", cls: "border-ac-line2 bg-ac-raise text-ac-faint", icon: MicOff },
  muted: { tone: "warn", cls: "border-ac-warn bg-ac-warn-tint text-ac-warn-text", icon: MicOff },
  armed: { tone: "brand", cls: "border-ac-brand-line bg-ac-brand-tint text-ac-brand-text", icon: MicIcon },
  listening: { tone: "ok", cls: "border-ac-ok bg-ac-ok-tint text-ac-ok-text", icon: AudioLines },
  pause: { tone: "ok", cls: "border-ac-ok bg-ac-raise text-ac-ok-text", icon: Pause },
  writing: { tone: "info", cls: "border-ac-info bg-ac-info-tint text-ac-info-text", icon: PenLine },
  "sending-in": { tone: "warn", cls: "border-ac-warn bg-ac-warn-tint text-ac-warn-text", icon: Send },
  speaking: { tone: "info", cls: "border-ac-info bg-ac-raise text-ac-info-text", icon: Volume2 },
};

const STATE_KEYS: Record<Exclude<MicState, "sending-in">, TKey> = {
  off: "voice.state.off",
  muted: "voice.state.muted",
  armed: "voice.state.armed",
  listening: "voice.state.listening",
  pause: "voice.state.pause",
  writing: "voice.state.writing",
  speaking: "voice.state.speaking",
};

export interface MicDevice {
  id: string;
  name: string;
}

export interface MicProps {
  state: MicState;
  /** voice.level, 0..1. */
  level: number;
  onPress: () => void;
  onRelease: () => void;
  /** Keys other than Space/Enter reaching the element (Esc discards). */
  onKey: (key: string) => void;
  /** Seconds left while `state` is "sending-in". */
  seconds?: number;
  onDone?: () => void;
  devices?: MicDevice[];
  device?: string;
  onDevice?: (id: string) => void;
}

const ACTIVE: ReadonlySet<MicState> = new Set(["listening", "pause", "writing"]);

/** Why the ear could not start or listen (a `useVoice` reason), as a sentence. */
const REASONS: Record<string, TKey> = {
  voice_unavailable: "voice.unavailable",
  owner_busy: "voice.error.owner_busy",
  no_device: "voice.error.no_device",
  no_model: "voice.error.no_model",
  io: "voice.error.io",
  voice_io: "voice.error.io",
  voice_busy: "voice.error.busy",
  voice_in_use: "voice.error.in_use",
};
export const voiceReason = (why: string): string => t(Object.hasOwn(REASONS, why) ? REASONS[why]! : "voice.startFailed");

export function micText(state: MicState, seconds = 0): string {
  return state === "sending-in" ? tp("voice.state.sending", seconds) : t(STATE_KEYS[state]);
}

export function Mic({ state, level, onPress, onRelease, onKey, seconds, onDone, devices, device, onDevice }: MicProps) {
  const down = useRef(false);
  const { cls, icon: Icon } = MIC_TONES[state];
  const text = micText(state, seconds);
  const press = () => {
    if (down.current) return;
    down.current = true;
    onPress();
  };
  const release = () => {
    if (!down.current) return;
    down.current = false;
    onRelease();
  };
  const showLevel = state === "listening" || state === "pause";
  const clamped = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  return (
    <span className="inline-flex items-center gap-2" data-mic-state={state}>
      <button
        type="button"
        aria-pressed={ACTIVE.has(state)}
        aria-label={t("voice.mic.aria")}
        title={t(state === "muted" ? "voice.unmute" : "voice.mic.title")}
        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2 text-xs ${cls}`}
        onPointerDown={press}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={(e) => {
          if (e.key === " " || e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat) press();
          } else onKey(e.key);
        }}
        onKeyUp={(e) => {
          if (e.key === " " || e.key === "Enter") release();
        }}
      >
        <Icon className="size-4" aria-hidden />
        <span aria-hidden="true">{text}</span>
      </button>
      {showLevel && (
        <span
          role="meter"
          aria-label={t("voice.level.aria")}
          aria-valuemin={0}
          aria-valuemax={1}
          aria-valuenow={clamped}
          className="inline-block h-1.5 w-12 overflow-hidden rounded-full bg-ac-line"
        >
          <span className="block h-full bg-ac-ok" style={{ width: `${Math.round(clamped * 100)}%` }} />
        </span>
      )}
      {onDone && ACTIVE.has(state) && (
        <button type="button" title={t("voice.done.title")} className="h-8 rounded-lg border border-ac-line2 px-2 text-xs text-ac-soft" onClick={onDone}>
          {t("voice.done")}
        </button>
      )}
      {devices && devices.length > 1 && (
        <select aria-label={t("voice.device.aria")} value={device} onChange={(e) => onDevice?.(e.target.value)} className="h-8 rounded-lg border border-ac-line2 bg-ac-panel px-1 text-xs">
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {text}
      </span>
    </span>
  );
}
