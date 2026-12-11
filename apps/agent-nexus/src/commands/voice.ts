/**
 * `agent-nexus voice <subcommand>`: the CLI side of Nexus Voice
 * (road-to-a-voice-that-stops-when-you-do). The app calls these through its
 * CLI allow-list. The arguments are read here and only here, strictly: a flag
 * a subcommand does not name is refused, so no spoken call can carry a mode,
 * a model, an account or an approval.
 *
 *   send <session> <text|-> [--json]   spoken text into a running session, never marked as seen; a hosted one gets no Enter
 *   start --project P [--agent A] --prompt <text|-> [--confirm TOKEN] [--json]
 *   status [--json]                 the ear's owner, the CLI mute, the stored models
 *   doctor [--json]                 device, permission, model and owner; exit 1 when voice is blocked
 *   mute [on|off] [--json]          the flag the ear reads every second
 *   models [list|rm <id>|rm --all] [--json]
 *   settings [--json] · settings set <approvals|hint|selfOpen|sendOthers> <value> [--json] · settings reset [--json]
 */

import { die } from "../profiles.js";
import { doorExit, type DoorResult } from "./send.js";
import type { Starter } from "../start-mode.js";
import type { VoiceStartResult } from "../voice/start.js";
import { checkSetting, type VoiceSettingKey } from "../voice/settings.js";

export type VoiceArgs =
  | { sub: "send"; key: string; text: string; json: boolean }
  | { sub: "start"; project: string; agent?: string; prompt: string; confirm?: string; json: boolean }
  | { sub: "status"; json: boolean }
  | { sub: "doctor"; json: boolean }
  | { sub: "mute"; on: boolean; json: boolean }
  | { sub: "models"; action: "list"; json: boolean }
  | { sub: "models"; action: "rm"; id: string; json: boolean }
  | { sub: "models"; action: "rm-all"; json: boolean }
  | { sub: "settings"; action: "show"; json: boolean }
  | { sub: "settings"; action: "set"; key: VoiceSettingKey; value: string; json: boolean }
  | { sub: "settings"; action: "reset"; json: boolean };

const SETTINGS_USAGE = "agent-nexus voice settings [--json] | settings set approvals off|key-held|allowed [--json] | settings set hint|selfOpen|sendOthers on|off [--json] | settings reset [--json]";

interface Spec {
  usage: string;
  /** Switches without a value. */
  switches: readonly string[];
  /** Flags whose value is the next token, whatever it looks like. */
  values: readonly string[];
  /** At most this many words; `required` of them must be there (default: all). */
  positionals: number;
  required?: number;
  /** The second word is free text and taken as it is, even when it starts with a dash. */
  rawText?: boolean;
  build(pos: string[], sw: Set<string>, val: Map<string, string>): VoiceArgs;
  run(a: VoiceArgs): Promise<void>;
}

const SPECS: Record<string, Spec> = {
  send: {
    usage: "agent-nexus voice send <session> <text|-> [--json]",
    switches: ["--json"],
    values: [],
    positionals: 2,
    rawText: true,
    build: (pos, sw) => ({ sub: "send", key: pos[0]!, text: pos[1]!, json: sw.has("--json") }),
    run: (a) => runSend(a as Extract<VoiceArgs, { sub: "send" }>),
  },
  start: {
    usage: "agent-nexus voice start --project <name> [--agent <name>] --prompt <text|-> [--confirm <token>] [--json]",
    switches: ["--json"],
    values: ["--project", "--agent", "--prompt", "--confirm"],
    positionals: 0,
    build: (_pos, sw, val) => {
      const project = val.get("--project");
      const prompt = val.get("--prompt");
      if (project === undefined) throw new Error("voice start needs --project <name>");
      if (prompt === undefined) throw new Error("voice start needs --prompt <text|->: a voice start begins with what the session should do");
      return { sub: "start", project, prompt, ...(val.has("--agent") ? { agent: val.get("--agent")! } : {}), ...(val.has("--confirm") ? { confirm: val.get("--confirm")! } : {}), json: sw.has("--json") };
    },
    run: (a) => runStart(a as Extract<VoiceArgs, { sub: "start" }>),
  },
  status: {
    usage: "agent-nexus voice status [--json]",
    switches: ["--json"],
    values: [],
    positionals: 0,
    build: (_pos, sw) => ({ sub: "status", json: sw.has("--json") }),
    run: (a) => runStatus(a as Extract<VoiceArgs, { sub: "status" }>),
  },
  doctor: {
    usage: "agent-nexus voice doctor [--json]",
    switches: ["--json"],
    values: [],
    positionals: 0,
    build: (_pos, sw) => ({ sub: "doctor", json: sw.has("--json") }),
    run: (a) => runDoctor(a as Extract<VoiceArgs, { sub: "doctor" }>),
  },
  mute: {
    usage: "agent-nexus voice mute [on|off] [--json]",
    switches: ["--json"],
    values: [],
    positionals: 1,
    required: 0,
    build: (pos, sw) => {
      const w = pos[0] ?? "on";
      if (w !== "on" && w !== "off") throw new Error("usage: agent-nexus voice mute [on|off] [--json]");
      return { sub: "mute", on: w === "on", json: sw.has("--json") };
    },
    run: (a) => runMute(a as Extract<VoiceArgs, { sub: "mute" }>),
  },
  models: {
    usage: "agent-nexus voice models [list|rm <id>|rm --all] [--json]",
    switches: ["--json", "--all"],
    values: [],
    positionals: 2,
    required: 0,
    build: (pos, sw) => {
      const usage = "usage: agent-nexus voice models [list|rm <id>|rm --all] [--json]";
      const [action = "list", id] = pos;
      const json = sw.has("--json");
      if (action === "list" && id === undefined && !sw.has("--all")) return { sub: "models", action: "list", json };
      if (action === "rm" && sw.has("--all") && id === undefined) return { sub: "models", action: "rm-all", json };
      if (action === "rm" && !sw.has("--all") && id !== undefined) return { sub: "models", action: "rm", id, json };
      throw new Error(usage);
    },
    run: (a) => runModels(a as Extract<VoiceArgs, { sub: "models" }>),
  },
  settings: {
    usage: SETTINGS_USAGE,
    switches: ["--json"],
    values: [],
    positionals: 3,
    required: 0,
    build: (pos, sw) => {
      const [action, key, value] = pos;
      const json = sw.has("--json");
      if (action === undefined) return { sub: "settings", action: "show", json };
      if (action === "reset" && key === undefined) return { sub: "settings", action: "reset", json };
      if (action === "set" && key !== undefined && value !== undefined) {
        try {
          checkSetting(key, value);
        } catch (err) {
          throw new Error(`${(err as Error).message}; usage: ${SETTINGS_USAGE}`);
        }
        return { sub: "settings", action: "set", key: key as VoiceSettingKey, value, json };
      }
      throw new Error(`usage: ${SETTINGS_USAGE}`);
    },
    run: (a) => runSettings(a as Extract<VoiceArgs, { sub: "settings" }>),
  },
};

/** The arguments after `voice`; throws a sentence naming what is wrong. */
export function parseVoiceArgs(args: readonly string[]): VoiceArgs {
  const [sub, ...rest] = args;
  const spec = sub !== undefined ? SPECS[sub] : undefined;
  if (!spec) throw new Error(`usage: agent-nexus voice ${Object.keys(SPECS).join("|")} …`);
  const pos: string[] = [];
  const sw = new Set<string>();
  const val = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]!;
    if (pos.length === 1 && spec.rawText && !spec.switches.includes(t)) {
      // The text slot takes the token as it is: spoken words may start with a dash.
      pos.push(t);
    } else if (spec.values.includes(t)) {
      if (val.has(t)) throw new Error(`voice ${sub} takes ${t} once`);
      const v = rest[++i];
      if (v === undefined) throw new Error(`${t} needs a value`);
      val.set(t, v);
    } else if (spec.switches.includes(t)) {
      sw.add(t);
    } else if (t.startsWith("-") && t !== "-") {
      throw new Error(`voice ${sub} does not take ${t}; usage: ${spec.usage}`);
    } else if (pos.length < spec.positionals) {
      pos.push(t);
    } else {
      throw new Error(`voice ${sub} takes no more words; usage: ${spec.usage}`);
    }
  }
  if (pos.length < (spec.required ?? spec.positionals)) throw new Error(`usage: ${spec.usage}`);
  return spec.build(pos, sw, val);
}

/** The most `-` reads from stdin; a spoken text is far shorter. */
export const STDIN_MAX = 64 * 1024;

/** The stream as UTF-8, refused as soon as it passes `max` bytes, before the rest is read. */
export async function readCapped(stream: AsyncIterable<Buffer | string>, max: number = STDIN_MAX): Promise<string> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of stream) {
    const b = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    n += b.length;
    if (n > max) throw new Error(`the text on stdin is longer than ${max / 1024} KiB; nothing was sent`);
    parts.push(b);
  }
  return Buffer.concat(parts).toString("utf8");
}

export interface VoiceCliDeps {
  startedBy?: () => Starter[] | null;
  stdin?: AsyncIterable<Buffer | string>;
  resolveKey?: (ref: string) => Promise<string | null>;
}

/** `voice send` as the CLI runs it: the caller is checked before anything, stdin included, is read. */
export async function voiceSendCli(a: Extract<VoiceArgs, { sub: "send" }>, d: VoiceCliDeps = {}): Promise<DoorResult> {
  const { callerRefusal, startersHere, voiceSend } = await import("../voice/deliver.js");
  const starters = (d.startedBy ?? startersHere)();
  const no = (reason: string, code: DoorResult["code"] = "not_offered"): DoorResult => ({ v: 1, op: "send", key: a.key, via: null, status: "refused", code, reason });
  const refused = callerRefusal(starters);
  if (refused) return no(refused);
  const resolveKey = d.resolveKey ?? (async (ref: string) => (await import("./session-ref.js")).refToDoorKey(ref));
  const key = await resolveKey(a.key);
  if (!key) return no(`no session matches "${a.key}"`);
  let text: string;
  try {
    text = a.text === "-" ? await readCapped(d.stdin ?? process.stdin) : a.text;
  } catch (err) {
    return no((err as Error).message, "bad_command");
  }
  return voiceSend(key, text, { startedBy: () => starters });
}

async function runSend(a: Extract<VoiceArgs, { sub: "send" }>): Promise<void> {
  const r = await voiceSendCli(a);
  if (a.json) console.log(JSON.stringify(r));
  else if (r.status === "refused") console.error(`Refused: ${r.reason}`);
  else if (r.status === "expired") console.error(`Expired: ${r.reason}`);
  else if (r.status === "queued") console.log(`Queued for ${r.key}.`);
  else console.log(r.via === "host" ? `Put into the input line of ${r.key}; nothing is sent until you press Enter there.` : `Delivered to ${r.key} as its next turn, marked as spoken.`);
  process.exitCode = doorExit(r.status);
}

/** `voice start` as the CLI runs it: the caller is checked before stdin is read. */
export async function voiceStartCli(a: Extract<VoiceArgs, { sub: "start" }>, d: Omit<VoiceCliDeps, "resolveKey"> = {}): Promise<VoiceStartResult> {
  const [{ callerRefusal, startersHere }, { voiceStart }] = await Promise.all([import("../voice/deliver.js"), import("../voice/start.js")]);
  const starters = (d.startedBy ?? startersHere)();
  const refused = callerRefusal(starters);
  if (refused) return { v: 1, op: "voice.start", status: "refused", reason: refused };
  let prompt: string;
  try {
    prompt = a.prompt === "-" ? await readCapped(d.stdin ?? process.stdin) : a.prompt;
  } catch (err) {
    return { v: 1, op: "voice.start", status: "refused", reason: (err as Error).message };
  }
  return voiceStart({ project: a.project, ...(a.agent !== undefined ? { agent: a.agent } : {}), prompt, ...(a.confirm !== undefined ? { confirm: a.confirm } : {}) }, { startedBy: () => starters });
}

/** 0 announced or started, 1 refused or failed, 2 pending, 3 a question. */
export const startExit = (s: VoiceStartResult["status"]): 0 | 1 | 2 | 3 => (s === "announced" || s === "started" ? 0 : s === "question" ? 3 : s === "pending" ? 2 : 1);

async function runStart(a: Extract<VoiceArgs, { sub: "start" }>): Promise<void> {
  const r = await voiceStartCli(a);
  if (a.json) console.log(JSON.stringify(r));
  else if (r.status === "announced") console.log(`Start ${r.agent} on ${r.account} in ${r.folder} (${r.project.name})? Confirm within 2 minutes: agent-nexus voice start --project ${JSON.stringify(a.project)}${a.agent !== undefined ? ` --agent ${JSON.stringify(a.agent)}` : ""} --prompt … --confirm ${r.token}`);
  else if (r.status === "started") console.log(`${r.replay ? "Already started" : "Started"}: ${r.key ?? "a session whose key is not known yet"}.`);
  else if (r.status === "question") console.log(`${r.reason}\n${r.candidates.map((c) => `  ${c.name}`).join("\n")}`);
  else console.error(`${r.status === "pending" ? "Pending" : r.status === "failed" ? "Failed" : "Refused"}: ${r.reason}`);
  if (!a.json && (r.status === "announced" || r.status === "started")) {
    if (r.hint) console.log(`Voice hint (voice settings): "${r.hint}" goes in as an instruction; your prompt is unchanged.`);
    else if (r.hintSkipped) console.log(`${r.hintSkipped}.`);
  }
  process.exitCode = startExit(r.status);
}

async function runStatus(a: Extract<VoiceArgs, { sub: "status" }>): Promise<void> {
  const [{ ROOT }, { voiceStatus }] = await Promise.all([import("../profiles.js"), import("../voice/control.js")]);
  const s = await voiceStatus(ROOT);
  if (a.json) return void console.log(JSON.stringify(s));
  const o = s.owner;
  console.log(`Ear:    ${o ? `${o.kind}, pid ${o.pid}, since ${new Date(o.since).toISOString()}${o.fresh ? "" : " (stale)"}` : "not running"}`);
  console.log(`Mute:   ${s.muted ? "on (from the CLI)" : "off"}`);
  console.log(`Models: ${s.models.length ? s.models.map((m) => `${m.id} (${m.bytes} bytes${m.verified ? "" : ", not verified"})`).join(", ") : "none"}`);
}

async function runDoctor(a: Extract<VoiceArgs, { sub: "doctor" }>): Promise<void> {
  const [{ ROOT }, { voiceDoctor }] = await Promise.all([import("../profiles.js"), import("../voice/control.js")]);
  const d = await voiceDoctor(ROOT);
  if (a.json) console.log(JSON.stringify(d));
  else {
    for (const c of d.checks) console.log(`${c.status === "ok" ? "ok    " : c.status === "app" ? "app   " : "blocks"}  ${c.name.padEnd(10)} ${c.detail}`);
    console.log(d.ok ? "Nothing here blocks voice; the app checks the device and the permission." : "Voice is blocked by what is marked above.");
  }
  process.exitCode = d.ok ? 0 : 1;
}

async function runMute(a: Extract<VoiceArgs, { sub: "mute" }>): Promise<void> {
  const [{ ROOT }, { setMute }] = await Promise.all([import("../profiles.js"), import("../voice/control.js")]);
  try {
    setMute(ROOT, a.on);
  } catch (err) {
    die((err as Error).message);
  }
  if (a.json) console.log(JSON.stringify({ v: 1, muted: a.on }));
  else console.log(a.on ? "Muted: a running ear closes the microphone within a second; one started later starts muted." : "Mute flag removed. A running ear stays muted until you unmute it in the app's main window.");
}

async function runModels(a: Extract<VoiceArgs, { sub: "models" }>): Promise<void> {
  const [{ ROOT }, models] = await Promise.all([import("../profiles.js"), import("../voice/models.js")]);
  if (a.action === "list") {
    const list = await models.listModels(ROOT);
    if (a.json) console.log(JSON.stringify({ v: 1, models: list }));
    else console.log(list.length ? list.map((m) => `${m.id}  ${m.bytes} bytes${m.verified ? "" : "  not verified"}`).join("\n") : "No speech models stored.");
    return;
  }
  let removed: string[];
  try {
    if (a.action === "rm-all") {
      removed = (await models.listModels(ROOT)).map((m) => m.id);
      await models.deleteAll(ROOT);
    } else {
      removed = (await models.deleteModel(ROOT, a.id)) ? [a.id] : [];
    }
  } catch (err) {
    die((err as Error).message);
  }
  if (a.json) console.log(JSON.stringify({ v: 1, removed }));
  else console.log(a.action === "rm-all" ? "Removed the models folder." : removed.length ? `Removed ${a.id}.` : `No model ${a.id} is stored.`);
  if (a.action === "rm" && removed.length === 0) process.exitCode = 1;
}

export interface VoiceSettingsCliDeps {
  root?: string;
  startedBy?: () => Starter[] | null;
}

/** `voice settings …` as the CLI runs it: the settings after the action, or why the action was refused. */
export async function voiceSettingsCli(a: Extract<VoiceArgs, { sub: "settings" }>, d: VoiceSettingsCliDeps = {}): Promise<{ ok: true; settings: import("../voice/settings.js").VoiceSettings } | { ok: false; error: string }> {
  const [settings, root] = await Promise.all([import("../voice/settings.js"), d.root !== undefined ? d.root : import("../profiles.js").then((m) => m.ROOT)]);
  if (a.action === "reset") {
    settings.resetVoiceSettings(root);
    return { ok: true, settings: settings.readVoiceSettings(root) };
  }
  if (a.action === "set") {
    const starters = (d.startedBy ?? (await import("../voice/deliver.js")).startersHere)();
    const refused = settings.settingRefusal(a.key, a.value, starters);
    if (refused) return { ok: false, error: refused };
    return { ok: true, settings: settings.setVoiceSetting(root, a.key, a.value) };
  }
  return { ok: true, settings: settings.readVoiceSettings(root) };
}

async function runSettings(a: Extract<VoiceArgs, { sub: "settings" }>): Promise<void> {
  let r: Awaited<ReturnType<typeof voiceSettingsCli>>;
  try {
    r = await voiceSettingsCli(a);
  } catch (err) {
    r = { ok: false, error: (err as Error).message };
  }
  if (!r.ok) {
    if (a.json) console.log(JSON.stringify({ v: 1, ok: false, error: r.error }));
    else console.error(`Refused: ${r.error}`);
    process.exitCode = 2;
    return;
  }
  const s = r.settings;
  if (a.json) return void console.log(JSON.stringify({ ...s, ok: true }));
  if (a.action === "reset") console.log("Voice settings reset: every setting is off again.");
  console.log(`Approvals by voice: ${s.approvals}${s.approvals === "off" ? " (only on the screen)" : s.approvals === "key-held" ? " (allow once, only while Talk is held, after it was read out)" : " (allow once, after it was read out)"}`);
  console.log(`Voice hint:         ${s.hint ? "on (sessions started by voice get one sentence about short questions)" : "off"}`);
  console.log(`Mic opens itself:   ${s.selfOpen ? "on (after a question in conversation mode, with a tone first)" : "off"}`);
  console.log(`Send to others:     ${s.sendOthers ? "on (a spoken \"tell <session>: <text>\" may go to a session other than the open chat, after it was named and you said yes)" : "off"}`);
}

export async function cmdVoice(rest: readonly string[]): Promise<void> {
  let a: VoiceArgs;
  try {
    a = parseVoiceArgs(rest);
  } catch (err) {
    die((err as Error).message);
  }
  await SPECS[a.sub]!.run(a);
}
