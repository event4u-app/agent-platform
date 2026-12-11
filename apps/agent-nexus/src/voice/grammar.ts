import {
  APPROVE_ONCE,
  COMMANDS,
  FILLER_WORDS,
  NEGATIONS,
  REFUSALS,
  REFUSAL_REASON,
  type CommandEntry,
  type RefusalEntry,
  type VoiceLang,
} from "./grammar-data.js";

export type { VoiceLang } from "./grammar-data.js";

export type VoiceCommand =
  | { kind: "status"; scope: "running" | "waiting" | "session"; session: string | null; callsModel: false }
  | { kind: "hush" }
  | { kind: "interrupt"; session: string | null; needsConfirm: true }
  | { kind: "start"; project: string; agent: string | null; prompt: string | null }
  /** Text for a running session named by voice (2.6); what happens to it is the conversation's decision. */
  | { kind: "send"; session: string; text: string }
  | { kind: "conversation"; on: boolean }
  | { kind: "mute"; on: boolean }
  | { kind: "later" }
  /** Allow once (3.7): an intent only, applied by the conversation to the approval it read out, if the settings allow it. */
  | { kind: "approve" }
  | { kind: "dictation"; text: string }
  | { kind: "refused"; category: RefusalEntry["category"]; reason: string };

const FOLD: Record<string, string> = { "ä": "a", "ö": "o", "ü": "u", "ß": "s", "é": "e", "è": "e", "á": "a", "à": "a", "’": "'", "‘": "'", "`": "'" };
const BLANK = new Set([".", ",", "!", "?", ";", '"', "„", "“", "”", "(", ")", "-", "_", "…", "–", "—"]);

/** Same length as the input, so a slot found in the folded text can be cut from the original. */
export function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const lower = ch.toLowerCase();
    const c = lower.length === 1 ? lower : ch;
    out += BLANK.has(c) ? " " : (FOLD[c] ?? c);
  }
  return out;
}

const escapeRe = (c: string): string => c.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

function slotSource(type: string | undefined): string {
  if (type === "word") return "[^\\s:]+";
  if (type === "rest") return ".*";
  return ".+?";
}

export function compilePattern(pattern: string, anchored: boolean): RegExp {
  let body = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === "(") body += "(?:";
    else if (ch === "[") body += "(?:";
    else if (ch === "]") body += ")?";
    else if (ch === ")" || ch === "|" || ch === "?" || ch === "*") body += ch;
    else if (ch === "{") {
      const end = pattern.indexOf("}", i);
      if (end < 0) throw new Error(`unclosed slot in pattern: ${pattern}`);
      const [name, type] = pattern.slice(i + 1, end).split(":");
      body += `(?<${name}>${slotSource(type)})`;
      i = end;
    } else if (ch === " ") body += "\\s+";
    else if (ch === ":") body += "\\s*:\\s*";
    else body += escapeRe(fold(ch));
  }
  const full = anchored ? `^\\s*(?:${body})\\s*$` : `(?<![a-z])(?:${body})(?![a-z])`;
  return new RegExp(full, "d");
}

interface Compiled { entry: CommandEntry; res: RegExp[] }
interface CompiledRefusal { entry: RefusalEntry; res: RegExp[] }

const commandRes: Record<VoiceLang, Compiled[]> = { de: [], en: [] };
for (const lang of ["de", "en"] as const) {
  for (const entry of COMMANDS) commandRes[lang].push({ entry, res: entry[lang].map((p) => compilePattern(p, true)) });
}
const refusalRes: CompiledRefusal[] = REFUSALS.map((entry) => ({
  entry,
  res: entry.patterns.map((p) => compilePattern(p, entry.anchored)),
}));

const approveOnceRes: RegExp[] = APPROVE_ONCE.map((p) => compilePattern(p, true));

const FILLER_RE = new RegExp(`(?<![a-z'])(?:${FILLER_WORDS.join("|")})(?![a-z'])`, "g");

/** Politeness words are blanked in the matching view only; slots are cut from the original text. */
const withoutFillers = (folded: string): string => folded.replace(FILLER_RE, (m) => " ".repeat(m.length));

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

const sendRes: Record<VoiceLang, Compiled | undefined> = {
  de: commandRes.de.find((x) => x.entry.id === "send"),
  en: commandRes.en.find((x) => x.entry.id === "send"),
};

/** The category of the first refusal `folded` matches, or null. */
function refusal(folded: string): RefusalEntry["category"] | null {
  const words = wordCount(folded);
  for (const { entry, res } of refusalRes) {
    if (words > entry.maxWords) continue;
    if (res.some((re) => re.test(folded))) return entry.category;
  }
  return null;
}

function hasNegation(folded: string): boolean {
  const padded = ` ${folded.replace(/\s+/g, " ").trim()} `;
  return NEGATIONS.some((n) => padded.includes(` ${fold(n)} `));
}

function slots(m: RegExpExecArray, original: string): Record<string, string> {
  const out: Record<string, string> = {};
  const groups = m.indices?.groups ?? {};
  for (const [name, range] of Object.entries(groups)) {
    if (!range) continue;
    const v = original.slice(range[0], range[1]).trim();
    if (v) out[name] = v;
  }
  return out;
}

/**
 * Maps one utterance to a command from the fixed grammar, a refusal, or dictation.
 * Never calls a model. A negated sentence is never a command.
 */
export function parseCommand(text: string, lang: VoiceLang): VoiceCommand {
  const folded = withoutFillers(fold(text));
  if (!folded.trim() || hasNegation(folded)) return { kind: "dictation", text };

  if (approveOnceRes.some((re) => re.test(folded))) return { kind: "approve" };

  // A send (2.6) carries its text as a message: a mode, model or account phrase in it is text for the other session,
  // never a change here. Only the session's name is checked for a refusal, so the colon hides none.
  const send = sendRes[lang];
  if (send) {
    for (const re of send.res) {
      const m = re.exec(folded);
      if (!m) continue;
      if (refusal(m.groups?.session ?? "")) break;
      return build(send.entry, slots(m, text));
    }
  }

  const words = wordCount(folded);
  const hit = refusal(folded);
  if (hit) return { kind: "refused", category: hit, reason: REFUSAL_REASON[hit] };

  for (const { entry, res } of commandRes[lang]) {
    if (entry.maxWords !== undefined && words > entry.maxWords) continue;
    for (const re of res) {
      const m = re.exec(folded);
      if (!m) continue;
      return build(entry, slots(m, text));
    }
  }
  return { kind: "dictation", text };
}

function build(entry: CommandEntry, captured: Record<string, string>): VoiceCommand {
  const f = entry.fields;
  switch (f.kind) {
    case "status":
      return { kind: "status", scope: f.scope as "running" | "waiting" | "session", session: captured.session ?? null, callsModel: false };
    case "hush":
      return { kind: "hush" };
    case "interrupt":
      return { kind: "interrupt", session: captured.session ?? null, needsConfirm: true };
    case "start":
      return { kind: "start", project: captured.project ?? "", agent: captured.agent ?? null, prompt: captured.prompt ?? null };
    case "send":
      return { kind: "send", session: captured.session ?? "", text: captured.text ?? "" };
    case "conversation":
      return { kind: "conversation", on: f.on === true };
    case "mute":
      return { kind: "mute", on: f.on === true };
    default:
      return { kind: "later" };
  }
}
