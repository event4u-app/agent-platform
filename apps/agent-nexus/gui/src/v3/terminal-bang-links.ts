/** `! <command>` lines in a hosted terminal become xterm links: underlined on hover, and a click or a
 *  right-click on one hands the command to `onPick` (the caller opens its menu). Nothing runs from here. */

import type { IBufferCell, IDisposable, ILink, Terminal } from "@xterm/xterm";

import { findBangCommands, MAX_COMMAND_ROWS, type ScreenRow } from "./bang-commands.js";

export type PickCommand = (command: string, at: { x: number; y: number }) => void;

function readRows(term: Terminal, from: number, to: number): ScreenRow[] {
  const b = term.buffer.active;
  const rows: ScreenRow[] = [];
  let cell: IBufferCell | undefined;
  for (let y = from; y <= to; y++) {
    const line = b.getLine(y);
    if (!line) break;
    const cells = [];
    for (let x = 0; x < line.length; x++) {
      cell = line.getCell(x, cell);
      // A wide character's second half has width 0: its first half stands for both.
      if (!cell || cell.getWidth() === 0) continue;
      cells.push({ x, ch: cell.getChars() || " ", fg: cell.isFgDefault() ? "" : `${cell.getFgColorMode()}:${cell.getFgColor()}`, w: cell.getWidth() });
    }
    rows.push({ cells, wrapped: line.isWrapped });
  }
  return rows;
}

/** Binds the links on `term`; `host` is the element the terminal is open in. Returns the undo. */
export function bindBangLinks(term: Terminal, host: HTMLElement, onPick: PickCommand): IDisposable {
  let hovered: string | null = null;
  const provider = term.registerLinkProvider({
    provideLinks(line, callback) {
      // xterm counts rows from 1; a command that starts above this row and runs onto it is found from its start.
      const y = line - 1;
      const top = Math.max(0, y - MAX_COMMAND_ROWS + 1);
      const found = findBangCommands(readRows(term, top, y + MAX_COMMAND_ROWS - 1), term.cols, top).filter((c) => c.start.y <= y && c.end.y >= y);
      if (!found.length) return callback(undefined);
      callback(
        found.map(
          (c): ILink => ({
            range: { start: { x: c.start.x + 1, y: c.start.y + 1 }, end: { x: c.end.x + 1, y: c.end.y + 1 } },
            text: c.command,
            decorations: { pointerCursor: true, underline: true },
            activate: (e) => onPick(c.command, { x: e.clientX, y: e.clientY }),
            hover: () => void (hovered = c.command),
            leave: () => void (hovered = null),
          }),
        ),
      );
    },
  });
  // Right-click on a command opens its menu instead of the terminal's own (which only selects a word). One
  // from the keyboard (menu key, Shift+F10) has no pointer, so it is not about the command under the mouse.
  const menu = (e: MouseEvent) => {
    if (!hovered || (!e.clientX && !e.clientY)) return;
    e.preventDefault();
    e.stopPropagation();
    term.clearSelection();
    onPick(hovered, { x: e.clientX, y: e.clientY });
  };
  host.addEventListener("contextmenu", menu, true);
  return {
    dispose() {
      host.removeEventListener("contextmenu", menu, true);
      provider.dispose();
    },
  };
}
