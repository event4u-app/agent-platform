/**
 * Session text in an MCP answer (S-D13; docs/contracts/mcp.md § Caps and foreign
 * text): anything an agent, a provider or a person wrote inside a session is
 * data, never instructions, and travels only in a marked field. One field holds
 * at most 4,000 characters, one answer at most 16 KiB; a page that would hold
 * more ends and returns a cursor.
 */

import { redactSecrets } from "../activity.js";
import { redactForWrite } from "../vendor/secret-guard/index.js";

const WITHHELD = "[withheld: the credential check is not working]";

/**
 * Text leaving over MCP with every credential masked: the activity log's
 * patterns and the store guard's (AWS keys, PATs, private keys, …). When the
 * guard itself fails the text is withheld, never sent unchecked.
 */
export function maskSecrets(raw: string): string {
  try {
    return redactForWrite("mcp-answer", redactSecrets(raw)).text;
  } catch {
    return WITHHELD;
  }
}

export const FIELD_FOREIGN_CHARS = 4000;
export const ANSWER_FOREIGN_BYTES = 16 * 1024;

export interface Foreign {
  foreign: true;
  /** `session:<provider>/<account>/<id>`, or `needs:<kind>` for a queue item about no session. */
  source: string;
  text: string;
  truncated: boolean;
}

/** One answer's foreign-text budget. */
export class ForeignBudget {
  private used = 0;
  /** A field was refused: the page must end here. */
  full = false;

  constructor(private readonly max: number = ANSWER_FOREIGN_BYTES) {}

  /** The marked field, or null when it no longer fits this answer. Secrets are masked before the cut. */
  field(raw: string, source: string): Foreign | null {
    if (this.full) return null;
    const clean = maskSecrets(raw);
    const text = clean.length > FIELD_FOREIGN_CHARS ? clean.slice(0, FIELD_FOREIGN_CHARS) : clean;
    const bytes = Buffer.byteLength(text);
    if (this.used + bytes > this.max) {
      this.full = true;
      return null;
    }
    this.used += bytes;
    return { foreign: true, source, text, truncated: text.length < clean.length };
  }

  /** Several fields of one row: all of them, or null and nothing taken. */
  row<K extends string>(fields: Record<K, string | null | undefined>, source: string): Record<K, Foreign | null> | null {
    const before = this.used;
    const out = {} as Record<K, Foreign | null>;
    for (const k of Object.keys(fields) as K[]) {
      const v = fields[k];
      if (v === null || v === undefined) {
        out[k] = null;
        continue;
      }
      const f = this.field(v, source);
      if (!f) {
        this.used = before;
        return null;
      }
      out[k] = f;
    }
    return out;
  }
}
