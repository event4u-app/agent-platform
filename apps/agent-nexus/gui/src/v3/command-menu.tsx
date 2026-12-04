/** The menu of a `! <command>` in a hosted terminal: run it in this session (typed as `!` + the command +
 *  Return, as the person would), put it in the prompt without running it, or copy it. The command itself
 *  heads the menu, so what runs is read before it runs. */

import { createPortal } from "react-dom";
import { Copy, Play, TextCursorInput } from "lucide-react";

import { t } from "../i18n/index.js";
import { Anchored, Menu, type MenuItem } from "./menus.js";
import { placeAt } from "./markdown/link-menu.js";
import { shownCommand } from "./bang-commands.js";

export interface CommandMenuHandlers {
  run: () => void;
  insert: () => void;
  copy: () => void;
}

/** The menu's rows. Pure. */
export function commandMenu(command: string, on: CommandMenuHandlers): MenuItem[] {
  return [
    { label: "", note: `! ${shownCommand(command)}` },
    { id: "run", label: t("ui.command.run"), icon: <Play />, onClick: on.run },
    { id: "insert", label: t("ui.command.insert"), icon: <TextCursorInput />, onClick: on.insert },
    { id: "copy", label: t("ui.command.copy"), icon: <Copy />, onClick: on.copy },
  ];
}

export function CommandMenu({ command, at, anchor, onClose, act }: { command: string; at: { x: number; y: number }; anchor: Element; onClose: () => void; act: CommandMenuHandlers }) {
  const pick = (f: () => void) => () => (onClose(), f());
  const p = placeAt(anchor, at.x, at.y);
  const layer = (
    <Anchored onClose={onClose} className={p.shell ? "absolute z-50" : "fixed z-50"} style={{ left: p.left, top: p.top }}>
      <Menu label={t("ui.command.menu")} width={300} items={commandMenu(command, { run: pick(act.run), insert: pick(act.insert), copy: pick(act.copy) })} autoFocus />
    </Anchored>
  );
  return p.shell ? createPortal(layer, p.shell) : layer;
}
