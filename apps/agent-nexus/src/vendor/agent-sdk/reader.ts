// Generated from packages/agent-sdk by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Reading contract lines as a client does: tolerant within version 1, strict
 * about everything else, and never silent (session.md, "Versioning"). Pure.
 *
 * A line comes back as a `line` (possibly with notes on what was tolerated) or
 * as a `rejected` result that says why. Nothing is dropped without a result.
 */

import { BRIDGE_FIELDS, checkEvent, checkValue, EVENT_FIELDS, SESSION_CONTRACT_VERSION, type SessionEvent, type SessionLine } from "./contract.js";

/** Why a line was not read: not JSON, a version this reader does not know, a bridge kind it does not know, or a known kind with wrong fields. */
export type RejectReason = "not-json" | "version" | "unknown-bridge" | "malformed";

export type ReadResult =
  /** `notes`: what the reader tolerated (an extra field dropped, an unknown event kind read as `unknown`); empty for a strict contract line. */
  | { ok: true; line: SessionLine; notes: string[] }
  | { ok: false; reason: RejectReason; text: string; errors: string[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The fields of `o` named in `keep`, and a note per field dropped. */
function only(o: Record<string, unknown>, keep: readonly string[], at: string): [Record<string, unknown>, string[]] {
  const out: Record<string, unknown> = {};
  const notes: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (keep.includes(k)) out[k] = v;
    else notes.push(`${at}${k}: unknown field ignored`);
  }
  return [out, notes];
}

/** One parsed value as a reader takes it. `text` is what the result shows for a rejected line. */
export function readValue(o: unknown, text: string = JSON.stringify(o) ?? String(o)): ReadResult {
  const strict = checkValue(o);
  if (!strict.length) return { ok: true, line: o as SessionLine, notes: [] };
  const reject = (reason: RejectReason, errors: string[]): ReadResult => ({ ok: false, reason, text, errors });
  if (!isObj(o)) return reject("malformed", strict);
  if ("v" in o && o.v !== SESSION_CONTRACT_VERSION) return reject("version", strict);
  if ("bridge" in o && "event" in o) return reject("malformed", strict);
  const head = "v" in o ? { v: SESSION_CONTRACT_VERSION as 1 } : {};
  if ("event" in o) {
    const [, topNotes] = only(o, ["v", "event"], "");
    const e = o.event;
    if (!isObj(e) || typeof e.t !== "string") return reject("malformed", strict);
    if (!Object.hasOwn(EVENT_FIELDS, e.t)) {
      return { ok: true, line: { ...head, event: { t: "unknown", kind: e.t } }, notes: [...topNotes, `event "${e.t}" is not known to this reader; read as unknown`] };
    }
    const t = e.t as SessionEvent["t"];
    const [fields, notes] = only(e, ["t", ...EVENT_FIELDS[t]], `${t}: `);
    const errors = checkEvent(fields);
    if (errors.length) return reject("malformed", errors);
    return { ok: true, line: { ...head, event: fields as SessionEvent }, notes: [...topNotes, ...notes] };
  }
  if (!("bridge" in o)) return reject("malformed", strict);
  const kind = o.bridge;
  if (typeof kind !== "string" || !Object.hasOwn(BRIDGE_FIELDS, kind)) return reject(typeof kind === "string" ? "unknown-bridge" : "malformed", strict);
  const [fields, notes] = only(o, ["v", "bridge", ...BRIDGE_FIELDS[kind]!], `${kind}: `);
  const errors = checkValue(fields);
  if (errors.length) return reject("malformed", errors);
  return { ok: true, line: fields as SessionLine, notes };
}

/** One line of text as a reader takes it. */
export function readLine(text: string): ReadResult {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return { ok: false, reason: "not-json", text, errors: ["the line is not JSON"] };
  }
  return readValue(o, text);
}

/**
 * Splits a byte stream's text into lines: `push` returns the lines a chunk
 * completed, `end` the last one if it had no newline. Blank lines are skipped;
 * a CRLF ending is read as LF.
 */
export function lineSplitter(): { push(chunk: string): string[]; end(): string[] } {
  let buf = "";
  const take = (parts: string[]) => parts.map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "");
  return {
    push(chunk) {
      buf += chunk;
      const parts = buf.split("\n");
      buf = parts.pop()!;
      return take(parts);
    },
    end() {
      const rest = buf;
      buf = "";
      return take([rest]);
    },
  };
}
