// Colour math shared by the generators, the contrast check and the theme
// contract. No dependencies.

export function parseHex(hex) {
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex ?? "");
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
}

/** `rgba(r, g, b, a)` → { rgb, alpha }. */
export function parseRgba(value) {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(value ?? "");
  if (!m) throw new Error(`not an rgba() colour: ${value}`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
}

export function toHex(rgb) {
  return "#" + rgb.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
}

/** A translucent colour drawn on an opaque surface, flattened to the opaque result. */
export function blendOver(rgbaValue, surfaceHex) {
  const { rgb, alpha } = parseRgba(rgbaValue);
  const bg = parseHex(surfaceHex);
  return toHex(rgb.map((v, i) => v * alpha + bg[i] * (1 - alpha)));
}

/** Hue in degrees [0, 360), saturation and lightness in [0, 1]. */
export function hsl(hex) {
  const [r, g, b] = parseHex(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return { h: h * 360, s, l };
}

function oneDecimal(x) {
  const r = Math.round(x * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

/** shadcn's channel triple `"H S% L%"`, one decimal where needed. */
export function hslChannels(hex) {
  const { h, s, l } = hsl(hex);
  return `${oneDecimal(h)} ${oneDecimal(s * 100)}% ${oneDecimal(l * 100)}%`;
}

/** WCAG 2 relative luminance. */
export function luminance(hex) {
  const f = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const [r, g, b] = parseHex(hex);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** WCAG 2 contrast ratio of two opaque colours. */
export function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

export const round2 = (x) => Math.round(x * 100) / 100;
