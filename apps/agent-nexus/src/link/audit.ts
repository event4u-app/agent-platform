/**
 * One audit line per MCP tool call (S-D13; road-to-one-session-behind-every-door
 * 7.6). The record (`<root>/mcp/audit.jsonl`, store `mcp-audit`): who called
 * (the client's own name), which tool, its tier, allowed or refused and why,
 * how long it took, the cap and the server's switches. Never the arguments and
 * never an answer: a call's arguments can carry session text.
 *
 * Like the approvals record, every line passes the store guard without a
 * quarantine: while the guard does not work the line is skipped, never held.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "../locks.js";
import { ROOT } from "../profiles.js";
import { cleanJson, refuseSecrets, StoreRefused } from "../store-guard.js";
import type { Group, Tier } from "./door.js";

export const MCP_AUDIT_STORE = "mcp-audit";
/** Rotated to `audit.jsonl.1` past this size; one older file is kept. */
export const MCP_AUDIT_MAX_BYTES = 1024 * 1024;

export const auditFile = (root: string = ROOT): string => path.join(root, "mcp", "audit.jsonl");

/** `rule`: the tool's own rule refused the call (shot_request); `refusal` names which. */
export type RefusedBy = "unknown" | "link-off" | "group" | "read-only" | "tier" | "cap" | "rule";

export interface McpAuditLine {
  v: 1;
  at: string;
  /** The server process, so `mcp status` can tell servers apart. */
  pid: number;
  /** `clientInfo.name` from initialize — chosen by the client, not proof of who is behind it. */
  client: string;
  /** The tool's name when the server knows it; anything else is `other`. */
  tool: string;
  tier: Tier | null;
  outcome: "allowed" | "refused";
  refusedBy?: RefusedBy;
  /** With `refusedBy: "rule"`: the rule's category (`no-session`, `cooldown`, …), never the arguments. */
  refusal?: string;
  /** The answer was `isError: true` (a refusal, or an allowed call that failed). */
  error: boolean;
  ms: number;
  cap: Tier | null;
  door: { tier: Tier; groups: Group[]; readOnly: boolean; scoped: boolean };
}

function appendLine(file: string, line: string, maxBytes: number): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(file, () => {
    try {
      if (fs.statSync(file).size > maxBytes) fs.renameSync(file, `${file}.1`);
    } catch {
      // no file yet
    }
    fs.appendFileSync(file, line + "\n", { mode: 0o600 });
  });
}

/** Append one line through the store guard; while the guard fails it is skipped, never held. */
export function appendAudit(line: McpAuditLine, root: string = ROOT, maxBytes: number = MCP_AUDIT_MAX_BYTES): void {
  let text = JSON.stringify(line);
  try {
    refuseSecrets(MCP_AUDIT_STORE, text);
  } catch (err) {
    if (!(err instanceof StoreRefused) || err.refusal.reason !== "secret-found") return;
    const clean = cleanJson(MCP_AUDIT_STORE, line);
    if (clean === null) return;
    text = JSON.stringify(clean);
  }
  appendLine(auditFile(root), text, maxBytes);
}

/** Every line, oldest first (the rotated file, then the current one); unreadable lines are skipped. */
export function readAudit(root: string = ROOT): McpAuditLine[] {
  const out: McpAuditLine[] = [];
  for (const f of [`${auditFile(root)}.1`, auditFile(root)]) {
    let text = "";
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const l of text.split("\n")) {
      if (!l.trim()) continue;
      try {
        const o = JSON.parse(l) as McpAuditLine;
        if (o && o.v === 1 && typeof o.tool === "string") out.push(o);
      } catch {
        // a half-written line
      }
    }
  }
  return out;
}
