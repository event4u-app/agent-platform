/**
 * Voice contract v1 (docs/contracts/voice.md): the lines the ear writes and the
 * commands it reads, one JSON object per line. Types and checks only, no I/O.
 * The check is strict on purpose: a line with an unknown field, a long string
 * or a non-finite number is refused, so a line cannot carry audio.
 */

export const VOICE_VERSION = 1;

export const VOICE_STATES = ["off", "muted", "armed", "listening", "pause", "writing", "speaking"] as const;
export type VoiceState = (typeof VOICE_STATES)[number];

export const VOICE_FINAL_REASONS = ["silence", "stop", "hard_stop"] as const;
export type VoiceFinalReason = (typeof VOICE_FINAL_REASONS)[number];

export const VOICE_ERROR_CODES = ["owner_busy", "no_device", "no_model", "bad_command", "io"] as const;
export type VoiceErrorCode = (typeof VOICE_ERROR_CODES)[number];

export const VOICE_LANGS = ["de", "en"] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number];

export const VOICE_OWNER_KINDS = ["app", "cli"] as const;
export type VoiceOwnerKind = (typeof VOICE_OWNER_KINDS)[number];

export const VOICE_MAX_STRING = 4096;
export const VOICE_MAX_VOCAB = 256;
export const VOICE_MAX_VOCAB_NAME = 128;

export interface VoiceOwner {
  pid: number;
  kind: VoiceOwnerKind;
  since: number;
  beat: number;
}

export type VoiceEvent =
  | { v: 1; t: "voice.state"; state: VoiceState }
  | { v: 1; t: "voice.level"; level: number }
  | { v: 1; t: "voice.partial"; utt: string; text: string }
  | { v: 1; t: "voice.final"; utt: string; text: string; lang: string; engine: string; start: number; reason: VoiceFinalReason }
  | { v: 1; t: "voice.wake"; phrase: string }
  | { v: 1; t: "voice.said"; id: string }
  | { v: 1; t: "voice.error"; code: VoiceErrorCode; message: string; owner?: VoiceOwner };

export type VoiceCommand =
  | { cmd: "arm" }
  | { cmd: "listen"; lang: VoiceLang }
  | { cmd: "stop" }
  | { cmd: "cancel" }
  | { cmd: "mute"; on: boolean }
  | { cmd: "say"; id: string; text: string }
  | { cmd: "hush" }
  | { cmd: "vocab"; names: string[] }
  | { cmd: "quit" };

type Obj = Record<string, unknown>;
type Check = (x: unknown) => string | null;

const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);

const str: Check = (x) => {
  if (typeof x !== "string") return "must be a string";
  if (x.length > VOICE_MAX_STRING) return `longer than ${VOICE_MAX_STRING}`;
  return null;
};
const idStr: Check = (x) => str(x) ?? (x === "" ? "must not be empty" : null);
const num: Check = (x) => (typeof x === "number" && Number.isFinite(x) ? null : "must be a finite number");
const level: Check = (x) => num(x) ?? ((x as number) < 0 || (x as number) > 1 ? "must be between 0 and 1" : null);
const bool: Check = (x) => (typeof x === "boolean" ? null : "must be a boolean");
const oneOf = (list: readonly string[]): Check => (x) => (typeof x === "string" && list.includes(x) ? null : `must be one of ${list.join("|")}`);
const owner: Check = (x) => {
  if (!isObj(x)) return "must be an object";
  return checkFields(x, { pid: num, kind: oneOf(VOICE_OWNER_KINDS), since: num, beat: num }, {});
};
const names: Check = (x) => {
  if (!Array.isArray(x)) return "must be an array";
  if (x.length > VOICE_MAX_VOCAB) return `more than ${VOICE_MAX_VOCAB} names`;
  for (const n of x) {
    const e = str(n);
    if (e) return `name ${e}`;
    if ([...(n as string)].length > VOICE_MAX_VOCAB_NAME) return `name longer than ${VOICE_MAX_VOCAB_NAME}`;
  }
  return null;
};

function checkFields(o: Obj, required: Record<string, Check>, optional: Record<string, Check>): string | null {
  for (const k of Object.keys(o)) if (!(k in required) && !(k in optional) && k !== "v" && k !== "t" && k !== "cmd") return `unknown field ${JSON.stringify(k.slice(0, 40))}`;
  for (const [k, c] of Object.entries(required)) {
    if (!(k in o)) return `missing field ${k}`;
    const e = c(o[k]);
    if (e) return `${k} ${e}`;
  }
  for (const [k, c] of Object.entries(optional)) {
    if (k in o) {
      const e = c(o[k]);
      if (e) return `${k} ${e}`;
    }
  }
  return null;
}

const EVENT_FIELDS: Record<string, [Record<string, Check>, Record<string, Check>]> = {
  "voice.state": [{ state: oneOf(VOICE_STATES) }, {}],
  "voice.level": [{ level }, {}],
  "voice.partial": [{ utt: idStr, text: str }, {}],
  "voice.final": [{ utt: idStr, text: str, lang: idStr, engine: idStr, start: num, reason: oneOf(VOICE_FINAL_REASONS) }, {}],
  "voice.wake": [{ phrase: str }, {}],
  "voice.said": [{ id: idStr }, {}],
  "voice.error": [{ code: oneOf(VOICE_ERROR_CODES), message: str }, { owner }],
};

const COMMAND_FIELDS: Record<string, [Record<string, Check>, Record<string, Check>]> = {
  arm: [{}, {}],
  listen: [{ lang: oneOf(VOICE_LANGS) }, {}],
  stop: [{}, {}],
  cancel: [{}, {}],
  mute: [{ on: bool }, {}],
  say: [{ id: idStr, text: str }, {}],
  hush: [{}, {}],
  vocab: [{ names }, {}],
  quit: [{}, {}],
};

/** One line from the ear, checked strictly; `{error}` says why it was refused. */
export function parseVoiceEvent(line: string): VoiceEvent | { error: string } {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return { error: "not JSON" };
  }
  if (!isObj(o)) return { error: "not an object" };
  if (o.v !== VOICE_VERSION) return { error: "unsupported version" };
  if ("cmd" in o) return { error: "unknown field \"cmd\"" };
  if (typeof o.t !== "string" || !Object.hasOwn(EVENT_FIELDS, o.t)) return { error: "unknown t" };
  const [req, opt] = EVENT_FIELDS[o.t]!;
  const e = checkFields(o, req, opt);
  return e ? { error: e } : (o as unknown as VoiceEvent);
}

/** The one line to write to the ear's stdin; throws on a command that fails the same check. */
export function encodeVoiceCommand(cmd: VoiceCommand): string {
  const o: unknown = cmd;
  if (!isObj(o) || typeof o.cmd !== "string" || !Object.hasOwn(COMMAND_FIELDS, o.cmd)) throw new Error("unknown cmd");
  if ("t" in o || "v" in o) throw new Error("unknown field in command");
  const [req, opt] = COMMAND_FIELDS[o.cmd]!;
  const e = checkFields(o, req, opt);
  if (e) throw new Error(e);
  return JSON.stringify(o).replace(/[\r\n]/g, "");
}
