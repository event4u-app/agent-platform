/**
 * The typed quarantined read (road-to-one-harness-under-every-product 8.2,
 * 8.3, D12). Untrusted text — a mail body above all — is read by a quarantined
 * reader that returns only typed values: a boolean, an integer within bounds,
 * one of a fixed list, a calendar date. Whatever the reader answers is checked
 * against the field's type by code; an answer that does not fit is refused and
 * dropped, never passed on as text. A free string is never read here: it needs
 * the owner. The actor that acts on a mail sees these fields, not the mail.
 *
 * What code can answer from the message's own facts (the receiving server's
 * sender check, the received date) is answered by code and costs no model call.
 * The model is injected; without one, a field code cannot answer is
 * `unavailable`, and no call is made. Every call made is recorded, so a test can
 * assert the calls and nothing else (m4 I10).
 */

import type { MailMessage } from "../login-mail.js";
import { labelMail } from "./auth-results.js";

export type TypedField =
  | { name: string; type: "bool" }
  | { name: string; type: "int"; min?: number; max?: number }
  | { name: string; type: "enum"; values: readonly string[] }
  | { name: string; type: "date" }
  /** A free string: never read in quarantine; it needs the owner. */
  | { name: string; type: "string" };

export type TypedValue = boolean | number | string;

export type FieldResult =
  | { name: string; state: "value"; value: TypedValue }
  | { name: string; state: "refused"; reason: string }
  | { name: string; state: "needs-owner" }
  | { name: string; state: "unavailable" };

/** The quarantined reader: it sees one field and the untrusted text, and has no tools. */
export interface QuarantinedModel {
  extract(req: { field: Exclude<TypedField, { type: "string" }>; text: string }): Promise<unknown>;
}

export interface QuarantinedRead {
  values: FieldResult[];
  /** The fields the model was asked about, in order. */
  modelCalls: string[];
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A calendar day `YYYY-MM-DD` in years 1-9999 that exists. Pure. */
function realDay(v: string): boolean {
  const m = DAY.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1) return false;
  const day = new Date(0);
  day.setUTCFullYear(y, mo - 1, d);
  return day.getUTCFullYear() === y && day.getUTCMonth() === mo - 1 && day.getUTCDate() === d;
}

/** A raw answer as the field's type, or null when it does not fit. Pure. */
export function asTyped(field: Exclude<TypedField, { type: "string" }>, raw: unknown): TypedValue | null {
  switch (field.type) {
    case "bool":
      return typeof raw === "boolean" ? raw : null;
    case "int":
      return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= (field.min ?? Number.MIN_SAFE_INTEGER) && raw <= (field.max ?? Number.MAX_SAFE_INTEGER) ? raw : null;
    case "enum":
      return typeof raw === "string" && field.values.includes(raw) ? raw : null;
    case "date": {
      if (typeof raw !== "string") return null;
      if (!DATE.test(raw) || !realDay(raw.slice(0, 10))) return null;
      if (raw.length === 10) return raw;
      const at = Date.parse(raw);
      if (Number.isNaN(at)) return null;
      // The UTC day of a timestamp near the ends of the range can leave four-digit years (+010000-01-01): checked again.
      const out = new Date(at).toISOString().slice(0, 10);
      return realDay(out) ? out : null;
    }
  }
}

export interface ReadOptions {
  model?: QuarantinedModel;
  /** Answers code gives from facts it holds, by field name; tried before any model. */
  code?: Readonly<Record<string, () => unknown>>;
}

/** Read typed fields from untrusted text. */
export async function quarantinedRead(text: string, fields: readonly TypedField[], o: ReadOptions = {}): Promise<QuarantinedRead> {
  const values: FieldResult[] = [];
  const modelCalls: string[] = [];
  for (const field of fields) {
    if (field.type === "string") {
      values.push({ name: field.name, state: "needs-owner" });
      continue;
    }
    const byCode = o.code?.[field.name];
    let raw: unknown;
    if (byCode) raw = byCode();
    else if (o.model) {
      modelCalls.push(field.name);
      try {
        raw = await o.model.extract({ field, text });
      } catch {
        values.push({ name: field.name, state: "refused", reason: "the reader failed" });
        continue;
      }
    } else {
      values.push({ name: field.name, state: "unavailable" });
      continue;
    }
    const v = asTyped(field, raw);
    values.push(v === null ? { name: field.name, state: "refused", reason: `not a ${field.type}` } : { name: field.name, state: "value", value: v });
  }
  return { values, modelCalls };
}

/** A mail's body as plain text for the reader; markup is text, nothing in it is loaded. Pure. */
export function mailText(m: MailMessage): string {
  return [m.subject ?? "", m.body?.content ?? ""].filter(Boolean).join("\n\n");
}

/**
 * Read typed fields from a mail. `senderVerified` (bool) and `received` (date)
 * come from the message's own facts, by code; every other field goes to the
 * quarantined reader, if one is given.
 */
export async function readMailQuarantined(m: MailMessage, fields: readonly TypedField[], o: { model?: QuarantinedModel } = {}): Promise<QuarantinedRead> {
  const code: Record<string, () => unknown> = {
    senderVerified: () => labelMail(m).sender === "verified",
    received: () => m.receivedDateTime ?? null,
  };
  return quarantinedRead(mailText(m), fields, { ...o, code });
}
