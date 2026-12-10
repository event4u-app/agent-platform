import { useEffect, useState } from "react";

import { getBoardFigures, getPetChoice, onBoardFiguresChange } from "../../settings-store.js";
import { figureSheet } from "./figures.js";

const readUrl = () => (getBoardFigures() === "on" ? figureSheet(getPetChoice()).url : null);

/**
 * The sheet URL the open board's figures share, or null: the setting is off, or the document
 * is hidden (no decoded sheet while nobody can see it). Listeners only — no timer. While hidden
 * only the visibilitychange listener stays: the setting is neither read nor listened to, and is
 * read once when the document shows again.
 */
export function useBoardFigures(): string | null {
  const [hidden, setHidden] = useState(() => typeof document !== "undefined" && document.hidden);
  const [url, setUrl] = useState<string | null>(() => (hidden ? null : readUrl()));
  useEffect(() => {
    const fn = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  }, []);
  useEffect(() => {
    if (hidden) return;
    setUrl(readUrl());
    return onBoardFiguresChange(() => setUrl(readUrl()));
  }, [hidden]);
  return hidden ? null : url;
}
