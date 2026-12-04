/** `! <command>` — the line an agent hands the person to run in its own prompt (Claude Code's
 *  bash mode: the command runs there and its output lands in the conversation). Found in a
 *  hosted terminal's screen and in a chat's inline code. Agent output is untrusted: a command
 *  becomes runnable only when it is one line with no control or invisible format characters,
 *  so running it can never type more than the line the person was shown. Pure. */

/** The command in `! <command>` (inline code or a one-line block), or null. A block whose text
 *  breaks the line anywhere is not one command, even where the `!` stands alone on its line. */
export function bangCommand(text: string): string | null {
  if (/[\r\n]/.test(text.trim())) return null;
  const m = /^[ \t]*![ \t]+(\S.*?)[ \t]*$/.exec(text.trim());
  return m ? safeCommand(m[1]!) : null;
}

// Controls (C0, DEL, C1), and the format characters that reorder or hide text: what the menu shows
// would no longer be what is typed.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f­؜᠎​-‏‪-‮⁠-⁤⁦-⁯﻿￹-￻]/;

/** `cmd` when it can be typed as one prompt line: no line break, escape, other control or format character. */
export function safeCommand(cmd: string): string | null {
  const c = cmd.trim();
  if (!c || UNSAFE.test(c)) return null;
  return c;
}

/** `cmd` as a menu or tooltip shows it: runs of spaces stay as wide as they are typed. Pure. */
export function shownCommand(cmd: string): string {
  return cmd.replace(/ {2,}/g, (m) => ` ${" ".repeat(m.length - 1)}`);
}

/** The message a chat session gets from the play button: it has no bash mode of its own, so the agent is
 *  asked to run the command and goes through its usual permission prompt. English, like the app's other
 *  built-in prompts: it is sent to the agent. */
export function runCommandPrompt(cmd: string): string {
  const c = safeCommand(cmd);
  if (!c) throw new Error("not a command that can be run");
  return `Run this command and show me what it prints:\n\n\`\`\`sh\n${c}\n\`\`\``;
}

/** True when `line` (the row the cursor is on) is Claude Code's input with nothing typed in it: its prompt
 *  mark, perhaps inside the input box's side bars, and spaces. Anything else — a draft, another program,
 *  a row this cannot read — is false, so a command is never typed onto someone's unsent text. Pure. */
export function emptyPrompt(line: string): boolean {
  return /^\s*[│|]?\s*[❯>]\s*[│|]?\s*$/.test(line);
}

/** One terminal cell as the finder reads it: its character(s), a key for its foreground colour
 *  ("" for the default colour) and its width (2 for a wide character; its second half is left out). */
export interface ScreenCell {
  x: number;
  ch: string;
  fg: string;
  w?: number;
}

/** One buffer row: its cells and whether the terminal wrapped it from the row before. */
export interface ScreenRow {
  cells: readonly ScreenCell[];
  wrapped: boolean;
}

/** A command found on screen: where it starts and ends (0-based, end inclusive) and its text. */
export interface ScreenCommand {
  command: string;
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/** How many rows one command may run over; a longer one is not offered at all (never a part of it). */
export const MAX_COMMAND_ROWS = 8;

const blank = (c: ScreenCell | undefined) => !c || !c.ch.trim();
// Where `!` may stand: at a row's start or after a space or a mark that sets a prompt or quote apart.
const OPENER = /[\s❯›>$`'"(:⏺●*-]/;

/** The last non-blank cell of a row, or -1. */
function lastFilled(row: ScreenRow): number {
  for (let i = row.cells.length - 1; i >= 0; i--) if (!blank(row.cells[i])) return i;
  return -1;
}

/**
 * Every `! <command>` on `rows` (row 0 is buffer row `top`). A coloured `!` (Claude Code draws inline code in
 * its own colour) takes the run of cells in that colour; an uncoloured one takes the rest of its line. Both
 * follow rows the terminal wrapped. A coloured run also follows a break the CLI made, but only where the
 * row was full: the next row's first word would not have fitted on it. Lines printed one under the other in
 * the same colour are never joined. `cols` is the terminal width. Pure.
 */
export function findBangCommands(rows: readonly ScreenRow[], cols: number, top = 0): ScreenCommand[] {
  const out: ScreenCommand[] = [];
  for (let y = 0; y < rows.length; y++) {
    const cells = rows[y]!.cells;
    for (let i = 0; i < cells.length; i++) {
      const bang = cells[i]!;
      if (bang.ch !== "!") continue;
      const before = cells[i - 1];
      if (before && !OPENER.test(before.ch)) continue;
      if (cells[i + 1]?.ch !== " ") continue;
      const found = followCommand(rows, y, i, cols);
      if (!found) continue;
      out.push({ command: found.command, start: { x: bang.x, y: y + top }, end: { x: found.end.x, y: found.end.y + top } });
      // Carry on after it: a second command on the same row is its own.
      if (found.end.y !== y) break;
      i = cells.findIndex((c) => c.x > found.end.x) - 1;
      if (i < -1) break;
    }
  }
  return out;
}

/** The first word of a row from cell `from`, as wide as it is drawn. */
function firstWordWidth(row: ScreenRow, from: number): number {
  let w = 0;
  for (let i = from; i < row.cells.length && !blank(row.cells[i]); i++) w += row.cells[i]!.w ?? 1;
  return w;
}

function followCommand(rows: readonly ScreenRow[], y0: number, i0: number, cols: number): { command: string; end: { x: number; y: number } } | null {
  const fg = rows[y0]!.cells[i0]!.fg;
  let text = "";
  let end: { x: number; y: number } | null = null;
  let y = y0;
  let i = i0 + 1;
  for (let n = 0; ; n++) {
    if (n >= MAX_COMMAND_ROWS) return null;
    const row = rows[y]!;
    const next = rows[y + 1];
    const last = lastFilled(row);
    // A row the terminal wrapped is read to its last column: a space there is part of the command.
    const limit = next?.wrapped ? row.cells.length - 1 : last;
    let stopped = false;
    for (; i < row.cells.length && i <= limit; i++) {
      const c = row.cells[i]!;
      if (fg && c.fg !== fg) {
        stopped = true;
        break;
      }
      text += c.ch;
      if (!blank(c)) end = { x: c.x + (c.w ?? 1) - 1, y };
    }
    if (stopped || !next) break;
    if (next.wrapped) {
      y++;
      i = 0;
      continue;
    }
    // A break the CLI made: only a coloured run is followed, into a row that starts in its colour, and only
    // where the row was full — the next row's first word did not fit in what was left of this one.
    if (!fg || last < 0) break;
    const first = next.cells.findIndex((c) => !blank(c));
    if (first < 0 || next.cells[first]!.fg !== fg) break;
    const lastCell = row.cells[last]!;
    const room = cols - 1 - (lastCell.x + (lastCell.w ?? 1) - 1);
    const full = room <= 0;
    if (!full && firstWordWidth(next, first) + 1 <= room) break;
    if (!full) text += " ";
    y++;
    i = first;
  }
  if (!end) return null;
  // What prose put after an uncoloured command: a closing quote or the sentence's full stop.
  const cmd = safeCommand(fg ? text : text.replace(/[`'".,;]+$/, ""));
  return cmd ? { command: cmd, end } : null;
}
