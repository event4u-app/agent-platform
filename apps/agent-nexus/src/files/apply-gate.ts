/**
 * The apply gate per language (road-to-a-project-tree-that-keeps-its-references R9, step 4.4)
 * and the setting that switches apply on for a language whose gate passed.
 *
 * AI council 2026-12-10: apply is built now, behind a per-language setting that ships off.
 * TypeScript may be switched on (its golden gate passed, the replay is reported beside it);
 * PHP cannot be (its gate is not passed). Only a file move or rename applies; a folder move
 * stays a preview; an incomplete plan never applies, nor one whose unresolved names a file, root or
 * part find usages did not search (a credentials file, never read and never edited, excepted).
 *
 * Store: `<state root>/files-settings.json` (store-manifest row `files-settings`), 0600,
 * written atomically, unknown keys kept. Way out: `files settings set apply-typescript off`.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import type { MovePlan } from "./move-plan-types.js";
import { FileRefused, isSecretName } from "./paths.js";

export type GateLanguage = "typescript" | "php";

export interface GateRow {
  passed: boolean;
  evidence: string;
  open: string;
}

/** R9's table: what each language's gate rests on and what is still open. */
export const GATE_TABLE: Readonly<Record<GateLanguage, GateRow>> = {
  typescript: {
    passed: true,
    evidence:
      "golden gate: tests/fixtures/refs/golden.json (ts-app, ts-shared) checked by tests/files-refs.test.ts, zero wrongly preselected and zero missed mandatory edits; replay reported beside it (2026-12-09, n = 6 commits, one repository): 16/16 import specifiers exact, 0 wrongly preselected, 8 non-import path strings loose only, 3 missed",
    open: "replay on the owner's repositories (AC2); folder moves",
  },
  php: {
    passed: false,
    evidence: "golden fixtures only (tests/fixtures/refs php-app, php-lib)",
    open: "0.1's PHP replay and Phpactor not measured",
  },
};

export interface FileSettings {
  apply: { typescript: boolean };
}

export const FILES_SETTINGS_NAME = "files-settings.json";
export const fileSettingsFile = (root: string) => path.join(root, FILES_SETTINGS_NAME);

const OFF: FileSettings = { apply: { typescript: false } };

function readRaw(file: string): Record<string, unknown> {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Absent or unparsable: all off. Only a real `true` switches a language on. */
export function readFileSettings(file: string): FileSettings {
  const a = readRaw(file).apply as Record<string, unknown> | undefined;
  return { apply: { typescript: !!a && typeof a === "object" && a.typescript === true } };
}

/** Switch apply on or off for a language. On is refused where the gate has not passed; off is always allowed. */
export function setApply(file: string, language: string, on: boolean): FileSettings {
  if (language !== "typescript" && language !== "php") throw new FileRefused("gate", `no apply gate for ${language}; there are typescript and php`);
  const row = GATE_TABLE[language];
  if (on && !row.passed) throw new FileRefused("gate", `${language === "php" ? "PHP" : language} apply cannot be switched on: its gate has not passed (open: ${row.open})`);
  if (language === "php") return readFileSettings(file);
  const raw = readRaw(file);
  const apply = raw.apply && typeof raw.apply === "object" && !Array.isArray(raw.apply) ? (raw.apply as Record<string, unknown>) : {};
  const next = { ...raw, apply: { ...apply, typescript: on } };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return readFileSettings(file);
}

/** Unresolved kinds that say something was not searched (find usages' file-skipped, root-unreadable, deadline, limit). */
const UNSEARCHED = new Set<string>(["file-skipped", "root-unreadable", "deadline", "limit"]);

const TS_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/** The languages a plan's editable edits (and the moved file) belong to; `text` when none. */
export function languagesOf(plan: MovePlan): string[] {
  const out = new Set<string>();
  const edits = plan.groups.flatMap((g) => g.edits).filter((e) => !e.locked && e.after !== null);
  if (edits.some((e) => e.kind.startsWith("ts-")) || TS_FILE.test(plan.from.path)) out.add("typescript");
  if (edits.some((e) => e.kind.startsWith("php-")) || plan.fqcns.length > 0 || /\.php$/i.test(plan.from.path)) out.add("php");
  if (out.size === 0) out.add("text");
  return [...out];
}

export interface Gate {
  apply: boolean;
  reason: string;
  languages: string[];
  table: typeof GATE_TABLE;
}

/** Whether this plan may be applied under these settings, and the first thing that keeps it closed. */
export function gateFor(plan: MovePlan, settings: FileSettings = OFF): Gate {
  const languages = languagesOf(plan);
  const closed = (reason: string): Gate => ({ apply: false, reason, languages, table: GATE_TABLE });
  if (plan.from.kind !== "file") return closed("a folder move is a preview only; apply moves one file at a time");
  if (!plan.complete || plan.timedOut || plan.truncated > 0) return closed("the plan is incomplete (not every file was looked at, the deadline passed or the limit left refs out); it never applies");
  // What find usages did not search may hold an import the plan does not change. A credentials file is the one
  // exception: it is never read and never edited by any plan, so naming it is all there is to do.
  const unsearched = plan.unresolved.filter((u) => UNSEARCHED.has(u.kind) && !(u.kind === "file-skipped" && isSecretName(path.posix.basename(u.path))));
  if (unsearched.length) {
    const named = unsearched.slice(0, 3).map((u) => (u.path ? `${u.path}${u.line ? `:${u.line}` : ""}` : u.kind) + (u.reason ? ` (${u.reason})` : ""));
    return closed(`not everything was searched: ${named.join("; ")}${unsearched.length > 3 ? `; ${unsearched.length - 3} more` : ""}; the plan never applies`);
  }
  if (languages.includes("php")) return closed(`PHP apply is closed: its gate has not passed (open: ${GATE_TABLE.php.open})`);
  if (!languages.includes("typescript")) return closed("no language whose gate passed covers this move (plain text); it is a preview only");
  if (!settings.apply.typescript) return closed("TypeScript apply is off; switch it on with `agent-nexus files settings set apply-typescript on`");
  return { apply: true, reason: "TypeScript's gate passed and apply is on for TypeScript", languages, table: GATE_TABLE };
}
