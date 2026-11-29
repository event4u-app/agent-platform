/** The tray window's tallest height (logical px); Rust clamps to the same (TRAY_MAX_H). */
export const TRAY_MAX_HEIGHT = 720;
/** Room kept free above and below the popover on a short screen. */
const SCREEN_MARGIN = 24;

/**
 * How tall the tray card may be: 720 px, or less on a screen whose work area is shorter. The card caps itself at
 * this and lets its sessions box scroll, so the window (which follows the card) never cuts off the footer
 * (owner, 2026-11-29: "das tray menü ist manchmal abgeschnitten"). Pure.
 */
export function trayMaxHeight(availHeight: number | undefined = typeof window === "undefined" ? undefined : window.screen?.availHeight): number {
  if (!availHeight || !Number.isFinite(availHeight) || availHeight <= 0) return TRAY_MAX_HEIGHT;
  return Math.max(240, Math.min(TRAY_MAX_HEIGHT, Math.floor(availHeight - 2 * SCREEN_MARGIN)));
}
