/**
 * What the palette does besides going somewhere (road-to-the-workbench-second-pass 4.1): the
 * commands for the active session, and the secondary action of a row (⌘↵, Ctrl+↵ off macOS).
 * Pure; the window wires the picks to its overlays and acts.
 */

import { t } from "../i18n/index.js";
import type { LibraryRow } from "./pages.js";
import type { PaletteEntry } from "./overlays.js";

export type Secondary = "tab" | "resume";

/** What ⌘↵ does on a row: its explicit secondary; a new tab for what can open in one; nothing for an action. */
export function secondaryOf(e: PaletteEntry): Secondary | null {
  if (e.secondary) return e.secondary;
  if (e.group === "commands" && !e.id.startsWith("page:")) return null;
  return "tab";
}

/** Can the session resume, and does that restore it from the vault first? Null when it runs, or nothing is left to resume. */
export function resumeOf(key: string, table: readonly { key: string; live: boolean }[], library: readonly Pick<LibraryRow, "key" | "transcript" | "vault">[]): { fromVault: boolean } | null {
  if (table.find((s) => s.key === key)?.live) return null;
  const row = library.find((l) => l.key === key);
  if (!row) return null;
  if (row.transcript) return { fromVault: false };
  return row.vault.state === "saved" ? { fromVault: true } : null;
}

/** Session rows that can resume get ⌘↵ = Resume…; the rest keep the default (open in a new tab). */
export function decorateSessions(entries: readonly PaletteEntry[], table: readonly { key: string; live: boolean }[], library: readonly Pick<LibraryRow, "key" | "transcript" | "vault">[]): PaletteEntry[] {
  return entries.map((e) => (e.group === "sessions" && resumeOf(e.id, table, library) ? { ...e, secondary: "resume" as const } : e));
}

export interface CommandContext {
  /** The session of the active tab, when there is one. */
  active: { key: string; title: string; live: boolean } | null;
  /** The decision sheet can open for it (usage read, something runs on the account). */
  canMove: boolean;
  resume: { fromVault: boolean } | null;
  /** The keymap's labels for the commands that have a key. */
  hints: { move?: string; start?: string };
}

/** The palette's action commands: a move, a resume or an end for the active session, and a new session. A move that cannot open is left out. */
export function paletteCommands({ active, canMove, resume, hints }: CommandContext): PaletteEntry[] {
  const out: PaletteEntry[] = [];
  if (active) {
    const title = active.title;
    if (canMove) out.push({ id: "cmd:move", group: "commands", title: t("palette.cmdMove", { title }), ...(hints.move ? { hint: hints.move } : {}) });
    if (!active.live && resume) out.push({ id: "cmd:resume", group: "commands", title: t("palette.cmdResume", { title }) });
    if (active.live) out.push({ id: "cmd:end", group: "commands", title: t("palette.cmdEnd", { title }) });
  }
  out.push({ id: "cmd:new", group: "commands", title: t("palette.cmdNew"), ...(hints.start ? { hint: hints.start } : {}) });
  return out;
}
