// The WCAG contrast check of the token source, ported from agent-config's
// tokens/check-contrast.mjs (its S0.1 guarantee): the accent family and body
// and muted text clear AA on every surface step in both themes. Floors: 4.5:1
// text, 3:1 non-text UI. Semantic colours are reported, never gated (their
// values predate the guarantee).
import { blendOver, contrast, round2 } from "./color.mjs";
import { flatten } from "./tokens.mjs";

export const TEXT_FLOOR = 4.5;
export const UI_FLOOR = 3;

/** Every check as { label, ratio, floor, ok, gated }. */
export function contrastChecks(doc) {
  const checks = [];
  const gate = (label, fg, bg, floor) => {
    const ratio = round2(contrast(fg, bg));
    checks.push({ label, ratio, floor, ok: ratio >= floor, gated: true });
  };
  for (const theme of ["dark", "light"]) {
    const c = flatten(doc.color[theme]);
    const surfaces = { bg: c.bg, surface: c.surface, "surface-alt": c["surface-alt"], "surface-hover": c["surface-hover"], sidebar: c.sidebar };
    for (const [name, s] of Object.entries(surfaces)) {
      gate(`${theme}: accent as text on ${name}`, c.accent, s, TEXT_FLOOR);
      gate(`${theme}: accent-hover as text on ${name}`, c["accent-hover"], s, TEXT_FLOOR);
      gate(`${theme}: accent fill / ring vs ${name} (non-text)`, c.accent, s, UI_FLOOR);
      gate(`${theme}: focus-ring vs ${name} (non-text)`, c["focus-ring"], s, UI_FLOOR);
      gate(`${theme}: body text on ${name}`, c.text, s, TEXT_FLOOR);
      gate(`${theme}: muted text on ${name}`, c["text-muted"], s, TEXT_FLOOR);
    }
    gate(`${theme}: accent-fg on accent (button text)`, c["accent-fg"], c.accent, TEXT_FLOOR);
    gate(`${theme}: accent-fg on accent-hover (hovered button text)`, c["accent-fg"], c["accent-hover"], TEXT_FLOOR);
    for (const sem of ["success", "warning", "danger", "info"]) {
      for (const name of ["bg", "surface"]) {
        const ratio = round2(contrast(c[sem], surfaces[name]));
        checks.push({ label: `${theme}: ${sem} as text on ${name}`, ratio, floor: TEXT_FLOOR, ok: ratio >= TEXT_FLOOR, gated: false });
      }
    }
    // Recorded usage constraint: accent text on a soft chip, on bg and surface only.
    for (const name of ["bg", "surface"]) {
      gate(`${theme}: accent text on accent-soft chip over ${name}`, c.accent, blendOver(c["accent-soft"], surfaces[name]), TEXT_FLOOR);
    }
  }
  return checks;
}

export const contrastFailures = (doc) => contrastChecks(doc).filter((c) => c.gated && !c.ok);
