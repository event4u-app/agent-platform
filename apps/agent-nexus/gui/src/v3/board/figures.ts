/**
 * Figures on cards (roadmap 4.1, an experiment behind `agent-nexus-board-figures`, off by
 * default): the chosen pet on a council seat or arena line card, in the reaction row the
 * card's state already names. Pure — the state → reaction tables, the box size and the
 * inline style; the board decides whether to draw one (use-board-figures.ts).
 * Removal test: figures-removal.test.tsx.
 */
import type { CSSProperties } from "react";

import { ONE_X_FRAME_H, ONE_X_FRAME_W, ROWS, SHEET_COLS, SHEET_ROWS, petSheetUrl, type PetId, type Reaction } from "../../pet/model.js";
import type { Standing } from "./arena-model.js";
import type { LiveSeatState } from "./types.js";

/** A council seat's state → the pose. An answer waits to be weighed ("review", not a win);
 *  an empty chair draws no one — the chair stays. */
export const SEAT_REACTION: Record<LiveSeatState, Reaction | null> = {
  thinking: "running",
  answered: "review",
  failed: "failed",
  waiting: "waiting",
  skipped: "idle",
  absent: null,
};

/** An arena line's standing → the pose. Every way of being out is "failed". */
export const LINE_REACTION: Record<Standing, Reaction> = {
  champion: "jumping",
  fighting: "running",
  writing: "running",
  appealing: "review",
  alive: "idle",
  pending: "waiting",
  out: "failed",
  duplicate: "failed",
  "no-output": "failed",
};

/** 3/8 of the 1× frame: 18 × 19.5 px, no taller than either row it sits in (the council
 *  seat's 20 px badge, the arena line id's 13 px × 1.5 line). */
const SCALE = 3 / 8;
export const FIGURE_W = ONE_X_FRAME_W * SCALE;
export const FIGURE_H = ONE_X_FRAME_H * SCALE;

/**
 * The one sheet every figure on a board shares, at its decoded size. Always the 1× copy:
 * `getPetChoice()` only returns bundled pets and every bundled pet ships one (pinned by
 * tests/pet-sheets.test.mjs) — so no probe, which would decode the 11.5 MB export first.
 */
export function figureSheet(id: PetId): { url: string; width: number; height: number } {
  return { url: petSheetUrl(id, true), width: ONE_X_FRAME_W * SHEET_COLS, height: ONE_X_FRAME_H * SHEET_ROWS };
}

/** The inline style of one figure: the first frame of its row, plus the variables board.css's steps() run reads. */
export function figureStyle(url: string, reaction: Reaction): CSSProperties {
  const r = ROWS[reaction];
  const y = -r.row * FIGURE_H;
  return {
    width: `${FIGURE_W}px`,
    height: `${FIGURE_H}px`,
    backgroundImage: `url(${url})`,
    backgroundSize: `${FIGURE_W * SHEET_COLS}px ${FIGURE_H * SHEET_ROWS}px`,
    backgroundPosition: `0px ${y}px`,
    ["--fig-y" as string]: `${y}px`,
    ["--fig-end" as string]: `${-r.frames * FIGURE_W}px`,
    ["--fig-frames" as string]: String(r.frames),
    ["--fig-ms" as string]: `${r.durationMs}ms`,
  };
}
