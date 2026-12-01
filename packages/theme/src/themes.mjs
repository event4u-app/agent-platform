// Themes as data. A theme is { name, scheme, roles }: `roles` maps every role of
// the contract below to a colour. Every theme sets the same roles, and the
// status roles keep their meaning in every theme (info blue, warning orange,
// error red, success green), so a new theme can change how things look but not
// what a colour says.
import { contrast, hsl, parseHex, parseRgba, round2, toHex } from "./color.mjs";
import { TEXT_FLOOR } from "./contrast.mjs";
import { flatten, loadTokens } from "./tokens.mjs";

/** The role contract, by kind. */
export const ROLE_KINDS = {
  surface: ["bg", "surface", "surface-alt", "surface-hover", "sidebar"],
  line: ["border", "border-strong"],
  text: ["text", "text-muted", "text-subtle", "text-inverse"],
  accent: ["accent", "accent-hover", "accent-fg", "accent-soft", "focus-ring"],
  status: ["success", "success-soft", "warning", "warning-soft", "danger", "danger-soft", "info", "info-soft"],
};
export const ROLES = Object.values(ROLE_KINDS).flat();
export const SURFACE_ROLES = ROLE_KINDS.surface;
/** Roles drawn as text directly on a surface (text-inverse and accent-fg sit on fills). */
export const TEXT_ROLES = ["text", "text-muted", "text-subtle", "accent", "accent-hover"];

/** Fixed meaning of the status roles: the hue range (degrees, inclusive, may wrap) each must stay in. */
export const STATUS_SEMANTICS = {
  info: { role: "info", meaning: "blue", hue: [180, 250] },
  warning: { role: "warning", meaning: "orange", hue: [20, 60] },
  error: { role: "danger", meaning: "red", hue: [345, 15] },
  success: { role: "success", meaning: "green", hue: [90, 170] },
};

const inRange = (h, [from, to]) => (from <= to ? h >= from && h <= to : h >= from || h <= to);

/** The opaque rgb of a role value (`#rrggbb` or `rgba(...)`, alpha ignored), or null. */
function rgbOf(value) {
  try {
    return typeof value === "string" && value.startsWith("#") ? parseHex(value) : parseRgba(value).rgb;
  } catch {
    return null;
  }
}

/** Every reason this theme breaks the contract; empty when it holds. */
export function themeProblems(theme) {
  const problems = [];
  if (!theme || typeof theme.name !== "string" || !theme.name) return ["a theme needs a name"];
  if (theme.scheme !== "dark" && theme.scheme !== "light") problems.push(`${theme.name}: scheme must be dark or light`);
  const roles = theme.roles ?? {};
  for (const role of ROLES) {
    if (!(role in roles)) problems.push(`${theme.name}: missing role ${role}`);
    else if (!rgbOf(roles[role])) problems.push(`${theme.name}: ${role} is not a colour: ${roles[role]}`);
  }
  for (const role of Object.keys(roles)) {
    if (!ROLES.includes(role)) problems.push(`${theme.name}: unknown role ${role}`);
  }
  for (const [name, { role, meaning, hue }] of Object.entries(STATUS_SEMANTICS)) {
    for (const r of [role, `${role}-soft`]) {
      const rgb = rgbOf(roles[r]);
      if (!rgb) continue;
      const h = Math.round(hsl(toHex(rgb)).h);
      if (!inRange(h, hue)) problems.push(`${theme.name}: ${r} (${name}) must stay ${meaning}, hue ${hue[0]}–${hue[1]}°, is ${h}°`);
    }
  }
  return problems;
}

/** Returns the theme when it holds the contract, throws with every problem otherwise. */
export function defineTheme(theme) {
  const problems = themeProblems(theme);
  if (problems.length) throw new Error(`theme rejected:\n  ${problems.join("\n  ")}`);
  return theme;
}

/** The themes of a token document, in document order (dark, light). */
export function themesFromTokens(doc = loadTokens()) {
  return Object.keys(doc.color)
    .filter((k) => !k.startsWith("$"))
    .map((name) => defineTheme({ name, scheme: name, roles: flatten(doc.color[name]) }));
}

/** The ratio of each text role on each surface role. */
export function textContrast(theme) {
  const rows = [];
  for (const text of TEXT_ROLES) {
    for (const surface of SURFACE_ROLES) {
      const ratio = round2(contrast(theme.roles[text], theme.roles[surface]));
      rows.push({ theme: theme.name, text, surface, ratio, ok: ratio >= TEXT_FLOOR });
    }
  }
  return rows;
}
