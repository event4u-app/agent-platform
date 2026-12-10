import type { PetMotion, Reaction } from "../../pet/model.js";
import { cn } from "../../lib/utils.js";
import { figureStyle } from "./figures.js";

/** The decorative pet on a card (roadmap 4.1): first frame only unless motion is on or auto;
 *  board.css also stops it under reduced motion. Nothing for a null sheet or reaction. */
export function BoardFigure({ sheet, reaction, motion }: { sheet: string | null; reaction: Reaction | null; motion: PetMotion }) {
  if (!sheet || !reaction) return null;
  return <span aria-hidden="true" data-figure={reaction} className={cn("ab-figure shrink-0", motion !== "off" && "ab-figure-anim")} style={figureStyle(sheet, reaction)} />;
}
