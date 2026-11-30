/** The image-editor board's picture: a screenshot-like limits card (drawn as SVG, no real accounts) and the marks
 *  someone put on it — a box, numbered steps, an arrow, a pixelated name, a word — all still objects to select. */
import type { Doc } from "../image-editor/annotate.js";

const W = 660;
const H = 420;

const row = (y: number, name: string, color: string, pct: number, reset: string) => `
  <rect x="96" y="${y - 16}" width="4" height="22" rx="2" fill="${color}"/>
  <text x="114" y="${y}" font-size="19" fill="#c9ccd3">${name}</text>
  <rect x="290" y="${y - 9}" width="90" height="6" rx="3" fill="#3a3f48"/>
  <rect x="290" y="${y - 9}" width="${Math.round(0.9 * pct)}" height="6" rx="3" fill="#5f8f4e"/>
  <text x="460" y="${y}" font-size="18" fill="#c9ccd3" text-anchor="end">${pct}%</text>
  <text x="590" y="${y}" font-size="18" fill="#9aa0aa" text-anchor="end">${reset}</text>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, Inter, sans-serif">
  <rect width="${W}" height="${H}" fill="#1f2125"/>
  <rect x="60" y="30" width="560" height="360" rx="14" fill="#2a2d33"/>
  <rect x="76" y="48" width="528" height="52" rx="10" fill="#22252a" stroke="#3a3f48"/>
  <rect x="82" y="54" width="258" height="40" rx="8" fill="#353941"/>
  <text x="211" y="81" font-size="19" fill="#d6d9df" text-anchor="middle">Claude 6</text>
  <text x="472" y="81" font-size="19" fill="#9aa0aa" text-anchor="middle">Codex 2</text>
  <text x="80" y="136" font-size="17" fill="#9aa0aa">Limits · 5h</text>
  <text x="600" y="136" font-size="17" fill="#9aa0aa" text-anchor="end">resets</text>
  <rect x="76" y="152" width="528" height="222" rx="10" fill="#22252a" stroke="#3a3f48"/>
  ${row(194, "Work", "#e879f9", 3, "4h 14m")}
  ${row(242, "Private", "#60a5fa", 54, "5d 12h")}
  ${row(290, "Client A", "#a78bfa", 3, "4h 14m")}
  ${row(338, "Client B", "#2dd4bf", 54, "5d 12h")}
</svg>`;

export const SAMPLE_IMAGE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export const SAMPLE_MARKS: Doc = {
  crop: null,
  marks: [
    { id: "box", kind: "rect", color: "#ef4444", width: 4, a: { x: 70, y: 42 }, b: { x: 350, y: 106 } },
    { id: "s1", kind: "counter", color: "#ef4444", size: 30, at: { x: 362, y: 238 }, order: 1 },
    { id: "s2", kind: "counter", color: "#ef4444", size: 30, at: { x: 362, y: 334 }, order: 2 },
    { id: "arrow", kind: "arrow", color: "#ef4444", width: 4, a: { x: 470, y: 230 }, b: { x: 400, y: 238 }, style: "curved", bend: -18 },
    { id: "hide", kind: "pixelate", a: { x: 380, y: 52 }, b: { x: 570, y: 96 } },
    { id: "note", kind: "text", color: "#ef4444", size: 26, at: { x: 480, y: 214 }, text: "54% already?" },
  ],
};
