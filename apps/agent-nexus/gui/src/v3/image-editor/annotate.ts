/** The image editor's model: marks drawn over an image, in the image's own pixels. Every mark is an object
 *  with an id, so it can be found under the pointer, moved, reshaped by its handles, restyled, re-ordered
 *  and deleted after it was drawn. Also how the marks are painted onto a canvas, at any scale. */

export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

export type Tool = "select" | "arrow" | "rect" | "ellipse" | "line" | "pen" | "highlight" | "text" | "counter" | "pixelate" | "blur" | "spotlight" | "crop";

export type ShapeKind = "arrow" | "rect" | "ellipse" | "line";
export type AreaKind = "pixelate" | "blur" | "spotlight";

/** Two-corner marks: drawn by dragging from `a` to `b`. */
type Span = { a: Pt; b: Pt };

/** An arrow's look, after CleanShot's four (owner, 2026-11-30): a filled head, an open V, a head at both ends,
 *  or bent — `bend` is how far the curve's middle stands off the straight line, signed, in image pixels. */
export type ArrowStyle = "straight" | "open" | "double" | "curved";
export const ARROW_STYLES: readonly ArrowStyle[] = ["straight", "open", "double", "curved"];

export type Mark = { id: string } & (
  | ({ kind: ShapeKind; color: string; width: number; style?: ArrowStyle; bend?: number } & Span)
  | ({ kind: "highlight"; color: string } & Span)
  | ({ kind: AreaKind } & Span)
  | { kind: "pen"; color: string; width: number; points: Pt[] }
  | { kind: "text"; color: string; size: number; at: Pt; text: string }
  /** `order` is the step's place in the numbered sequence, apart from the paint order, so re-layering a step
   *  never renumbers it. Only the order among the counters matters; the values need not be consecutive. */
  | { kind: "counter"; color: string; size: number; at: Pt; order: number }
);
export type Kind = Mark["kind"];
/** An arrow: a two-corner shape whose kind is "arrow". */
export type ArrowMark = Extract<Mark, { kind: ShapeKind }> & { kind: "arrow" };

/** What undo steps through: the marks (in paint order, last on top) and the crop. */
export interface Doc {
  marks: Mark[];
  crop: Rect | null;
}

let seq = 0;
/** A fresh mark id. */
export const newId = (): string => `m${Date.now().toString(36)}-${(seq++).toString(36)}`;

/** The box two corners span, whichever way the drag went. Pure. */
export function rectOf(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** A bent arrow's control point: the chord's middle, moved `bend` along the chord's left normal. Pure. */
export function curveControl(a: Pt, b: Pt, bend: number): Pt {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return { x: (a.x + b.x) / 2 - (dy / len) * bend * 2, y: (a.y + b.y) / 2 + (dx / len) * bend * 2 };
}
/** The point at `t` on the quadratic curve a → b bent through `c`. Pure. */
export const curveAt = (a: Pt, c: Pt, b: Pt, t: number): Pt => ({ x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x, y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y });
/** The bend a curve's middle at `p` gives the arrow a → b: the inverse of the middle of `curveControl`. Pure. */
export function bendFor(a: Pt, b: Pt, p: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  return ((p.x - (a.x + b.x) / 2) * -dy + (p.y - (a.y + b.y) / 2) * dx) / len;
}
/** A bent arrow's default bend: a fifth of its length. Pure. */
export const defaultBend = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y) / 5;
const isCurved = (m: Mark): m is ArrowMark & { bend: number } => m.kind === "arrow" && m.style === "curved" && typeof m.bend === "number" && m.bend !== 0;
/** A mark's line as points: the curve sampled for a bent arrow, else its two ends. Pure. */
export function pathOf(m: Extract<Mark, { a: Pt; b: Pt }>, steps = 24): Pt[] {
  if (!isCurved(m)) return [m.a, m.b];
  const c = curveControl(m.a, m.b, m.bend);
  return Array.from({ length: steps + 1 }, (_, i) => curveAt(m.a, c, m.b, i / steps));
}

/** The image's stroke unit: lines stay as thick to the eye on a small crop as on a 5K screenshot. Pure. */
export const unitOf = (w: number, h: number): number => Math.max(2, Math.round(Math.max(w, h) / 450));

export const clampPt = (p: Pt, w: number, h: number): Pt => ({ x: Math.min(w, Math.max(0, p.x)), y: Math.min(h, Math.max(0, p.y)) });

/** A mark too small to mean anything (a click with a drag tool) is dropped. Pure. */
export function worthKeeping(m: Mark): boolean {
  if (m.kind === "pen") return m.points.length > 1;
  if (m.kind === "text") return m.text.trim().length > 0;
  if (m.kind === "counter") return true;
  const r = rectOf(m.a, m.b);
  return m.kind === "arrow" || m.kind === "line" ? Math.hypot(r.w, r.h) >= 4 : r.w >= 3 && r.h >= 3;
}

type Counter = Extract<Mark, { kind: "counter" }>;
/** The counters in step order; ties (never made by the editor) keep paint order. Pure. */
const stepsOf = (marks: readonly Mark[]): Counter[] => marks.filter((m): m is Counter => m.kind === "counter").sort((a, b) => a.order - b.order);

/** The numbers the counters show: 1, 2, 3 … by step order, not by paint order — so removing one renumbers the
 *  rest, while bringing one to the front or sending it to the back leaves every number as it was. Pure. */
export function counterNumbers(marks: readonly Mark[]): Map<string, number> {
  return new Map(stepsOf(marks).map((m, i) => [m.id, i + 1]));
}

/** The `order` a new step takes: after every existing one, so it shows the next number. Pure. */
export const nextOrder = (marks: readonly Mark[]): number => marks.reduce((n, m) => (m.kind === "counter" ? Math.max(n, m.order) : n), 0) + 1;

/** The step swapped with its neighbour in the sequence (`-1` one number earlier, `1` later). Paint order stays. Pure. */
export function shiftStep(d: Doc, id: string, dir: -1 | 1): Doc {
  const steps = stepsOf(d.marks);
  const i = steps.findIndex((m) => m.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= steps.length) return d;
  const a = steps[i];
  const b = steps[j];
  return { ...d, marks: d.marks.map((m) => (m.id === a.id ? { ...a, order: b.order } : m.id === b.id ? { ...b, order: a.order } : m)) };
}

// ---- Undo history: a list of docs and where we are in it. Pure helpers. ----

export interface History {
  docs: Doc[];
  at: number;
}
export const historyOf = (d: Doc): History => ({ docs: [d], at: 0 });
export const current = (h: History): Doc => h.docs[h.at];
/** A new step; the same doc again is no step. A new step after undo drops the undone branch. */
export const commit = (h: History, d: Doc): History => (d === current(h) ? h : { docs: [...h.docs.slice(0, h.at + 1), d], at: h.at + 1 });
export const undo = (h: History): History => ({ ...h, at: Math.max(0, h.at - 1) });
export const redo = (h: History): History => ({ ...h, at: Math.min(h.docs.length - 1, h.at + 1) });
export const canUndo = (h: History) => h.at > 0;
export const canRedo = (h: History) => h.at < h.docs.length - 1;

// ---- Doc edits. Pure. ----

export const findMark = (d: Doc, id: string | null): Mark | null => (id ? (d.marks.find((m) => m.id === id) ?? null) : null);
export const replaceMark = (d: Doc, m: Mark): Doc => ({ ...d, marks: d.marks.map((x) => (x.id === m.id ? m : x)) });
export const addMark = (d: Doc, m: Mark): Doc => ({ ...d, marks: [...d.marks, m] });
export const removeMark = (d: Doc, id: string): Doc => (d.marks.some((m) => m.id === id) ? { ...d, marks: d.marks.filter((m) => m.id !== id) } : d);
/** To the top of the stack (`front`) or the bottom. */
export function reorder(d: Doc, id: string, to: "front" | "back"): Doc {
  const m = findMark(d, id);
  if (!m) return d;
  const rest = d.marks.filter((x) => x.id !== id);
  const marks = to === "front" ? [...rest, m] : [m, ...rest];
  return marks.every((x, i) => x === d.marks[i]) ? d : { ...d, marks };
}

// ---- Geometry. ----

/** How wide a line of text is in image pixels; the editor passes a canvas measure, tests and jsdom use the estimate. */
export type Measure = (line: string, size: number) => number;
export const estimateWidth: Measure = (line, size) => line.length * size * 0.58;
export const LINE_HEIGHT = 1.2;
export const FONT_FAMILY = '-apple-system, "Inter", system-ui, sans-serif';
export const textFont = (size: number) => `600 ${size}px ${FONT_FAMILY}`;

export function boundsOf(m: Mark, measure: Measure = estimateWidth): Rect {
  switch (m.kind) {
    case "pen": {
      const xs = m.points.map((p) => p.x);
      const ys = m.points.map((p) => p.y);
      return rectOf({ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) });
    }
    case "text": {
      const lines = m.text.split("\n");
      const w = Math.max(m.size * 0.5, ...lines.map((l) => measure(l, m.size)));
      return { x: m.at.x, y: m.at.y, w, h: lines.length * m.size * LINE_HEIGHT };
    }
    case "counter":
      return { x: m.at.x - m.size / 2, y: m.at.y - m.size / 2, w: m.size, h: m.size };
    case "arrow": {
      if (!isCurved(m)) return rectOf(m.a, m.b);
      const pts = pathOf(m);
      return rectOf({ x: Math.min(...pts.map((q) => q.x)), y: Math.min(...pts.map((q) => q.y)) }, { x: Math.max(...pts.map((q) => q.x)), y: Math.max(...pts.map((q) => q.y)) });
    }
    default:
      return rectOf(m.a, m.b);
  }
}

const inside = (r: Rect, p: Pt, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
export const contains = (r: Rect, p: Pt) => inside(r, p);

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Whether `p` is on the mark itself: its stroke, its filled area, its words. Hollow shapes only on their outline. */
function onMark(m: Mark, p: Pt, tol: number, measure: Measure): boolean {
  switch (m.kind) {
    case "arrow":
    case "line": {
      const pts = pathOf(m);
      return pts.some((q, i) => i > 0 && distToSegment(p, pts[i - 1], q) <= tol + m.width / 2);
    }
    case "rect": {
      const r = rectOf(m.a, m.b);
      const t = tol + m.width / 2;
      const inner = { x: r.x + t, y: r.y + t, w: r.w - 2 * t, h: r.h - 2 * t };
      return inside(r, p, t) && !(inner.w > 0 && inner.h > 0 && inside(inner, p));
    }
    case "ellipse": {
      const r = rectOf(m.a, m.b);
      const rx = r.w / 2;
      const ry = r.h / 2;
      if (rx < 1 || ry < 1) return inside(r, p, tol + m.width / 2);
      const d = Math.hypot((p.x - r.x - rx) / rx, (p.y - r.y - ry) / ry);
      return Math.abs(d - 1) * Math.min(rx, ry) <= tol + m.width / 2;
    }
    case "pen":
      if (m.points.length === 1) return Math.hypot(p.x - m.points[0].x, p.y - m.points[0].y) <= tol + m.width / 2;
      return m.points.some((q, i) => i > 0 && distToSegment(p, m.points[i - 1], q) <= tol + m.width / 2);
    case "counter":
      return Math.hypot(p.x - m.at.x, p.y - m.at.y) <= m.size / 2 + tol;
    default:
      return inside(boundsOf(m, measure), p, tol);
  }
}

/** Only on the mark's own stroke or area (`exact`), or also inside a hollow box or ellipse. Pure. */
export function hits(m: Mark, p: Pt, tol: number, exact = false, measure: Measure = estimateWidth): boolean {
  if (onMark(m, p, tol, measure)) return true;
  return !exact && (m.kind === "rect" || m.kind === "ellipse") && inside(rectOf(m.a, m.b), p);
}

/** The topmost mark under `p`: marks hit on their stroke first, then the inside of hollow shapes. Pure. */
export function hitTest(marks: readonly Mark[], p: Pt, tol: number, measure: Measure = estimateWidth): Mark | null {
  for (let i = marks.length - 1; i >= 0; i--) if (onMark(marks[i], p, tol, measure)) return marks[i];
  for (let i = marks.length - 1; i >= 0; i--) if (hits(marks[i], p, tol, false, measure)) return marks[i];
  return null;
}

export const movePt = (p: Pt, dx: number, dy: number): Pt => ({ x: p.x + dx, y: p.y + dy });

export function translate(m: Mark, dx: number, dy: number): Mark {
  switch (m.kind) {
    case "pen":
      return { ...m, points: m.points.map((p) => movePt(p, dx, dy)) };
    case "text":
    case "counter":
      return { ...m, at: movePt(m.at, dx, dy) };
    default:
      return { ...m, a: movePt(m.a, dx, dy), b: movePt(m.b, dx, dy) };
  }
}

/** A crop moved by (dx, dy) but kept inside the image. Pure. */
export function moveRectWithin(r: Rect, dx: number, dy: number, w: number, h: number): Rect {
  return { ...r, x: Math.min(Math.max(0, r.x + dx), Math.max(0, w - r.w)), y: Math.min(Math.max(0, r.y + dy), Math.max(0, h - r.h)) };
}

/** End points (`a`, `b`) for arrows and lines, `c` the middle of a bent arrow; edges and corners for boxes. */
export type Handle = "a" | "b" | "c" | "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export const CORNERS = ["nw", "ne", "se", "sw"] as const;
export const BOX_HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Corner = (typeof CORNERS)[number];
const isCorner = (h: Handle): h is Corner => (CORNERS as readonly string[]).includes(h);
const OPPOSITE: Record<Corner, Corner> = { nw: "se", ne: "sw", se: "nw", sw: "ne" };

export function handlePoint(r: Rect, h: Handle): Pt {
  const x = h.includes("w") ? r.x : h.includes("e") ? r.x + r.w : r.x + r.w / 2;
  const y = h.includes("n") ? r.y : h.includes("s") ? r.y + r.h : r.y + r.h / 2;
  return { x, y };
}

/** How a mark is reshaped: by its two ends, by its box's eight handles, or scaled as a whole by its corners. */
export const reshapeOf = (k: Kind): "ends" | "box" | "scale" => (k === "arrow" || k === "line" ? "ends" : k === "pen" || k === "text" || k === "counter" ? "scale" : "box");

export function handlesOf(m: Mark, measure: Measure = estimateWidth): { h: Handle; at: Pt }[] {
  if (m.kind === "arrow" || m.kind === "line") {
    const ends: { h: Handle; at: Pt }[] = [
      { h: "a", at: m.a },
      { h: "b", at: m.b },
    ];
    return isCurved(m) ? [...ends, { h: "c", at: curveAt(m.a, curveControl(m.a, m.b, m.bend), m.b, 0.5) }] : ends;
  }
  const r = boundsOf(m, measure);
  const list: readonly Handle[] = reshapeOf(m.kind) === "box" ? BOX_HANDLES : CORNERS;
  return list.map((h) => ({ h, at: handlePoint(r, h) }));
}

/** `to` turned to the nearest 45° from `from`, at the same length (⇧ while drawing a line). Pure. */
export function snap45(from: Pt, to: Pt): Pt {
  const len = Math.hypot(to.x - from.x, to.y - from.y);
  const ang = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: from.x + Math.cos(ang) * len, y: from.y + Math.sin(ang) * len };
}

/** `b` moved so the box from `a` is a square (⇧ while drawing a box). Pure. */
export function squareFrom(a: Pt, b: Pt): Pt {
  const s = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  return { x: a.x + Math.sign(b.x - a.x || 1) * s, y: a.y + Math.sign(b.y - a.y || 1) * s };
}

/** The box `r` with the edges of handle `h` dragged to `p`; it may flip, it stays normalised. Pure. */
export function resizeBox(r: Rect, h: Handle, p: Pt, square = false): Rect {
  let x1 = r.x;
  let y1 = r.y;
  let x2 = r.x + r.w;
  let y2 = r.y + r.h;
  if (h.includes("w")) x1 = p.x;
  if (h.includes("e")) x2 = p.x;
  if (h.includes("n")) y1 = p.y;
  if (h.includes("s")) y2 = p.y;
  if (square && isCorner(h)) {
    const anchor = { x: h.includes("w") ? x2 : x1, y: h.includes("n") ? y2 : y1 };
    return rectOf(anchor, squareFrom(anchor, { x: h.includes("w") ? x1 : x2, y: h.includes("n") ? y1 : y2 }));
  }
  return rectOf({ x: x1, y: y1 }, { x: x2, y: y2 });
}

const MIN_SIZE = 4;

/** `orig` reshaped by dragging handle `h` to `p` — always from the mark as it was when the drag began. Pure. */
export function resizeMark(orig: Mark, h: Handle, p: Pt, shift = false, measure: Measure = estimateWidth): Mark {
  if (orig.kind === "arrow" || orig.kind === "line") {
    if (h === "a") return { ...orig, a: shift ? snap45(orig.b, p) : p };
    if (h === "b") return { ...orig, b: shift ? snap45(orig.a, p) : p };
    if (h === "c" && orig.kind === "arrow" && orig.style === "curved") return { ...orig, bend: bendFor(orig.a, orig.b, p) };
    return orig;
  }
  if (orig.kind === "pen" || orig.kind === "text" || orig.kind === "counter") {
    if (!isCorner(h)) return orig;
    // Scaled as a whole about the opposite corner, so a stroke or a word keeps its shape.
    const r = boundsOf(orig, measure);
    const anchor = handlePoint(r, OPPOSITE[h]);
    let k = Math.max(r.w > 0 ? Math.abs(p.x - anchor.x) / r.w : 0, r.h > 0 ? Math.abs(p.y - anchor.y) / r.h : 0);
    if (!(k > 0)) return orig;
    if (orig.kind !== "pen") k = Math.max(k, MIN_SIZE / orig.size);
    const scalePt = (q: Pt): Pt => ({ x: anchor.x + (q.x - anchor.x) * k, y: anchor.y + (q.y - anchor.y) * k });
    if (orig.kind === "pen") return { ...orig, points: orig.points.map(scalePt) };
    return { ...orig, at: scalePt(orig.at), size: orig.size * k };
  }
  const r = resizeBox(rectOf(orig.a, orig.b), h, p, shift);
  return { ...orig, a: { x: r.x, y: r.y }, b: { x: r.x + r.w, y: r.y + r.h } };
}

/** The mark with a new colour and/or size; marks without a colour (pixelate, blur, spotlight) keep theirs. Pure. */
export function restyle(m: Mark, s: { color?: string; width?: number; size?: number; arrow?: ArrowStyle }): Mark {
  if (s.arrow && m.kind === "arrow") {
    const bend = s.arrow === "curved" ? (m.bend || defaultBend(m.a, m.b)) : m.bend;
    return restyle({ ...m, style: s.arrow, ...(bend !== undefined ? { bend } : {}) }, { ...s, arrow: undefined });
  }
  switch (m.kind) {
    case "pixelate":
    case "blur":
    case "spotlight":
      return m;
    case "highlight":
      return s.color ? { ...m, color: s.color } : m;
    case "text":
    case "counter":
      return { ...m, ...(s.color ? { color: s.color } : {}), ...(s.size ? { size: s.size } : {}) };
    default:
      // Nothing that applies to this mark (an arrow's style on a line): the same mark, so no empty undo step.
      if (!s.color && !s.width) return m;
      return { ...m, ...(s.color ? { color: s.color } : {}), ...(s.width ? { width: s.width } : {}) };
  }
}

export const hasColor = (k: Kind) => k !== "pixelate" && k !== "blur" && k !== "spotlight";

// ---- Painting. ----

/** A scratch canvas; the editor's only other canvas is the one shown. */
function scratch(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Shrinks a region of what is painted so far and draws it back: blocky (pixelate) or soft (blur).
 *  `r` and `factor` are in image pixels; the canvas holds the image at `s` device pixels per image pixel. */
function coarsen(ctx: CanvasRenderingContext2D, r: Rect, factor: number, smooth: boolean, s: number, passes = 1) {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const x1 = Math.max(0, Math.floor(r.x * s));
  const y1 = Math.max(0, Math.floor(r.y * s));
  const x2 = Math.min(cw, Math.ceil((r.x + r.w) * s));
  const y2 = Math.min(ch, Math.ceil((r.y + r.h) * s));
  const w = x2 - x1;
  const h = y2 - y1;
  if (w < 1 || h < 1) return;
  const f = Math.max(1, factor * s);
  for (let i = 0; i < passes; i++) {
    const small = scratch(w / f, h / f);
    const sc = small.getContext("2d");
    if (!sc) return;
    sc.imageSmoothingEnabled = true;
    sc.drawImage(ctx.canvas, x1, y1, w, h, 0, 0, small.width, small.height);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = smooth;
    ctx.drawImage(small, 0, 0, small.width, small.height, x1, y1, w, h);
    ctx.restore();
  }
}

/** A head at `tip`, pointing along `from → tip`: filled, or an open V of the line's own width. Returns where the
 *  line should stop so it does not poke through a filled head. */
function head(ctx: CanvasRenderingContext2D, from: Pt, tip: Pt, width: number, open: boolean): Pt {
  const ang = Math.atan2(tip.y - from.y, tip.x - from.x);
  const size = Math.max(10, width * 4.5);
  const l = { x: tip.x - Math.cos(ang - 0.45) * size, y: tip.y - Math.sin(ang - 0.45) * size };
  const r = { x: tip.x - Math.cos(ang + 0.45) * size, y: tip.y - Math.sin(ang + 0.45) * size };
  ctx.beginPath();
  ctx.moveTo(l.x, l.y);
  ctx.lineTo(tip.x, tip.y);
  ctx.lineTo(r.x, r.y);
  if (open) {
    ctx.stroke();
    return tip;
  }
  ctx.closePath();
  ctx.fill();
  return { x: tip.x - Math.cos(ang) * size * 0.8, y: tip.y - Math.sin(ang) * size * 0.8 };
}

function arrow(ctx: CanvasRenderingContext2D, m: ArrowMark) {
  const style = m.style ?? "straight";
  if (isCurved(m)) {
    const c = curveControl(m.a, m.b, m.bend);
    // The head follows the curve's last stretch, so it points the way the line arrives.
    const end = head(ctx, curveAt(m.a, c, m.b, 0.9), m.b, m.width, false);
    ctx.beginPath();
    ctx.moveTo(m.a.x, m.a.y);
    ctx.quadraticCurveTo(c.x, c.y, end.x, end.y);
    ctx.stroke();
    return;
  }
  const open = style === "open";
  const end = head(ctx, m.a, m.b, m.width, open);
  const start = style === "double" ? head(ctx, m.b, m.a, m.width, false) : m.a;
  ctx.beginPath();
  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);
  ctx.stroke();
}

/** The text line a highlight was drawn over: from each pixel row's contrast (`ink`, top to bottom), the band of
 *  rows with ink around the drawn area's middle, gaps of up to a quarter of its height bridged, padded a little.
 *  Null when the area holds no text-like contrast, so the highlight stays as drawn. Pure. */
export function textBand(ink: readonly number[]): { top: number; bottom: number } | null {
  const max = Math.max(0, ...ink);
  if (!(max > 0)) return null;
  const on = ink.map((v) => v >= max * 0.25);
  const mid = Math.floor(ink.length / 2);
  // The run of inked rows nearest the middle.
  let seed = -1;
  for (let d = 0; d < ink.length && seed < 0; d++) {
    if (on[mid - d]) seed = mid - d;
    else if (on[mid + d]) seed = mid + d;
  }
  if (seed < 0) return null;
  let top = seed;
  let bottom = seed;
  while (top > 0 && on[top - 1]) top--;
  while (bottom < ink.length - 1 && on[bottom + 1]) bottom++;
  // Bridge small gaps (a line's ascenders and descenders, the dots of i and j) that stay close to the run.
  const gap = () => Math.max(2, Math.round((bottom - top + 1) / 4));
  for (let grew = true; grew; ) {
    grew = false;
    for (let i = bottom + 1; i < ink.length && i <= bottom + gap(); i++) if (on[i]) ((bottom = i), (grew = true));
    for (let i = top - 1; i >= 0 && i >= top - gap(); i--) if (on[i]) ((top = i), (grew = true));
  }
  const pad = Math.max(1, Math.round((bottom - top + 1) * 0.2));
  return { top: Math.max(0, top - pad), bottom: Math.min(ink.length - 1, bottom + pad) };
}

/** The highlighter's two passes: how strongly it tints light parts (multiply) and dark parts (screen). */
export const HIGHLIGHT_MULTIPLY = 0.38;
export const HIGHLIGHT_SCREEN = 0.28;

export interface PaintOptions {
  /** The image's size in image pixels (the canvas is that times `scale`). */
  width: number;
  height: number;
  /** Device pixels per image pixel; 1 for the exported PNG. */
  scale?: number;
  /** A mark left out — the text being typed, which shows in its input instead. */
  hide?: string | null;
}

/** Paints `img` with `marks` over it. Spotlights share one dim layer, so two of them light two places. */
export function paint(ctx: CanvasRenderingContext2D, img: CanvasImageSource, marks: readonly Mark[], o: PaintOptions) {
  const s = o.scale ?? 1;
  const W = o.width;
  const H = o.height;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(s, 0, 0, s, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, 0, 0, W, H);
  const u = unitOf(W, H);
  const nums = counterNumbers(marks);
  const spots = marks.flatMap((m) => (m.kind === "spotlight" && m.id !== o.hide ? [rectOf(m.a, m.b)] : []));
  let spotDone = false;
  for (const m of marks) {
    if (m.id === o.hide) continue;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    switch (m.kind) {
      case "pixelate":
        coarsen(ctx, rectOf(m.a, m.b), Math.max(6, u * 5), false, s);
        break;
      case "blur":
        coarsen(ctx, rectOf(m.a, m.b), Math.max(8, u * 6), true, s, 2);
        break;
      case "spotlight": {
        if (spotDone) break;
        spotDone = true;
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        for (const r of spots) ctx.rect(r.x, r.y, r.w, r.h);
        ctx.fill("evenodd");
        break;
      }
      case "highlight": {
        // Multiply tints light backgrounds and keeps dark text dark; it cannot lighten, so on a dark terminal
        // screenshot it would barely show. A second, lighter "screen" pass tints the dark parts too.
        const r = rectOf(m.a, m.b);
        ctx.fillStyle = m.color;
        ctx.globalAlpha = HIGHLIGHT_MULTIPLY;
        ctx.globalCompositeOperation = "multiply";
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.globalAlpha = HIGHLIGHT_SCREEN;
        ctx.globalCompositeOperation = "screen";
        ctx.fillRect(r.x, r.y, r.w, r.h);
        break;
      }
      case "rect":
      case "ellipse":
      case "line":
      case "arrow": {
        ctx.strokeStyle = m.color;
        ctx.fillStyle = m.color;
        ctx.lineWidth = m.width;
        if (m.kind === "arrow") arrow(ctx, m as ArrowMark);
        else if (m.kind === "line") {
          ctx.beginPath();
          ctx.moveTo(m.a.x, m.a.y);
          ctx.lineTo(m.b.x, m.b.y);
          ctx.stroke();
        } else {
          const r = rectOf(m.a, m.b);
          ctx.beginPath();
          if (m.kind === "ellipse") ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
          else if (typeof ctx.roundRect === "function") ctx.roundRect(r.x, r.y, r.w, r.h, Math.max(0, Math.min(m.width * 1.5, r.w / 2, r.h / 2)));
          else ctx.rect(r.x, r.y, r.w, r.h);
          ctx.stroke();
        }
        break;
      }
      case "pen": {
        ctx.strokeStyle = m.color;
        ctx.lineWidth = m.width;
        ctx.beginPath();
        m.points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
        break;
      }
      case "text": {
        ctx.font = textFont(m.size);
        ctx.textBaseline = "top";
        // An outline keeps the words readable on any part of a screenshot.
        ctx.lineWidth = Math.max(2, m.size / 6);
        ctx.strokeStyle = outlineFor(m.color);
        ctx.fillStyle = m.color;
        m.text.split("\n").forEach((line, i) => {
          ctx.strokeText(line, m.at.x, m.at.y + i * m.size * LINE_HEIGHT);
          ctx.fillText(line, m.at.x, m.at.y + i * m.size * LINE_HEIGHT);
        });
        break;
      }
      case "counter": {
        const r = m.size / 2;
        ctx.fillStyle = m.color;
        ctx.beginPath();
        ctx.arc(m.at.x, m.at.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, r / 7);
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.stroke();
        ctx.fillStyle = isLight(m.color) ? "#111111" : "#ffffff";
        ctx.font = `700 ${Math.round(r * 1.15)}px ${FONT_FAMILY}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(nums.get(m.id) ?? 1), m.at.x, m.at.y + r * 0.05);
        break;
      }
    }
    ctx.restore();
  }
}

const isLight = (c: string) => c === "#ffffff" || c === "#facc15";
/** The outline drawn around text so it reads on any background. Pure. */
export const outlineFor = (c: string) => (isLight(c) ? "rgba(0,0,0,0.7)" : "rgba(255,255,255,0.85)");

/** The finished image as PNG base64 (no `data:` prefix): painted at full size, then cut to the crop. */
export function exportPng(img: HTMLImageElement, doc: Doc): string {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const full = scratch(W, H);
  const ctx = full.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  paint(ctx, img, doc.marks, { width: W, height: H, scale: 1 });
  let out = full;
  const c = doc.crop;
  if (c && c.w >= 2 && c.h >= 2) {
    out = scratch(c.w, c.h);
    out.getContext("2d")?.drawImage(full, c.x, c.y, c.w, c.h, 0, 0, out.width, out.height);
  }
  return out.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}

/** Device pixels per image pixel for the shown canvas: sharp on Retina, never more than the image has,
 *  and capped in total so a 6000 px screenshot repaints quickly while marks are dragged. Pure. */
export function backingScale(viewScale: number, dpr: number, w: number, h: number, maxPixels = 4096 * 4096): number {
  const want = Math.min(1, viewScale * Math.max(1, dpr));
  const cap = Math.sqrt(maxPixels / Math.max(1, w * h));
  return Math.max(0.01, Math.min(want, cap));
}

/** Zoom steps the − and + buttons walk. */
export const ZOOMS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4] as const;
export function zoomStep(z: number, dir: 1 | -1): number {
  if (dir > 0) return ZOOMS.find((s) => s > z + 0.001) ?? ZOOMS[ZOOMS.length - 1];
  return [...ZOOMS].reverse().find((s) => s < z - 0.001) ?? ZOOMS[0];
}
