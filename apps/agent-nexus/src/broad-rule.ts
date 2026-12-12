/** Which Claude Code allow rules cover every use of their tool, and what that
 *  lets Claude do (arena verdict 2026-12-12: such a rule stays accepted, with a
 *  warning that names what it allows). `gui/src/broad-rule.ts` is the same
 *  module for the settings screen; tests/broad-rule.test.ts keeps both
 *  byte-identical below this header. Pure. */

export type BroadKind = "shell" | "write" | "read" | "web" | "search" | "any";

export interface BroadRule {
  rule: string;
  tool: string;
  kind: BroadKind;
}

// A Map, so a rule named `constructor` or `__proto__` finds no inherited entry.
const KIND = new Map<string, BroadKind>([
  ["Bash", "shell"],
  ["PowerShell", "shell"],
  ["Edit", "write"],
  ["Write", "write"],
  ["MultiEdit", "write"],
  ["NotebookEdit", "write"],
  ["Read", "read"],
  ["Glob", "read"],
  ["Grep", "read"],
  ["LS", "read"],
  ["NotebookRead", "read"],
  ["WebFetch", "web"],
  ["WebSearch", "search"],
]);

const ONLY_WILDCARDS = /^[\s*:]*$/;

/** A spec that matches every use of its tool. A path is every file only when
 *  anchored at the filesystem root (`//`); `~/`, `/` (the settings file), `./`
 *  and a bare pattern each start in one directory. */
function coversAll(kind: BroadKind, spec: string): boolean {
  const s = spec.trim();
  if (kind === "write" || kind === "read") return s.startsWith("//") && ONLY_WILDCARDS.test(s.slice(2));
  if (kind === "web") return ONLY_WILDCARDS.test(s.replace(/^domain:/, ""));
  return ONLY_WILDCARDS.test(s);
}

/** The rule as broad, or null when it is scoped to part of its tool (or is no rule). */
export function broadRule(raw: string): BroadRule | null {
  const rule = raw.trim();
  const m = /^([A-Za-z_][\w.-]*(?:__\*)?)(?:\((.+)\))?$/.exec(rule);
  if (!m || /[\r\n]/.test(rule)) return null;
  const name = m[1]!;
  if (name.startsWith("mcp__")) {
    // `mcp__server` and `mcp__server__*` are every tool of a server; `mcp__server__tool`
    // is one tool, and a parenthesised specifier on an MCP name matches no calls.
    const parts = name.split("__");
    const server = parts.length === 2 || (parts.length === 3 && parts[2] === "*");
    if (!server || !/^[\w.-]+$/.test(parts[1]!) || m[2] !== undefined) return null;
    return { rule, tool: `mcp__${parts[1]}`, kind: "any" };
  }
  if (name.endsWith("*")) return null;
  const kind = KIND.get(name) ?? "any";
  if (m[2] !== undefined && !coversAll(kind, m[2])) return null;
  return { rule, tool: name, kind };
}
