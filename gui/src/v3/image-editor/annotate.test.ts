import { describe, expect, it } from "vitest";
import { bendFor, curveAt, curveControl, defaultBend, pathOf, textBand, backingScale, boundsOf, commit, counterNumbers, current, handlesOf, historyOf, hitTest, nextOrder, paint, rectOf, redo, removeMark, reorder, resizeBox, resizeMark, restyle, shiftStep, snap45, translate, undo, unitOf, worthKeeping, zoomStep, HIGHLIGHT_SCREEN, type ArrowMark, type Doc, type Mark } from "./annotate.js";
import { base64Of, mediaTypeOf } from "./image-source.js";
import { matchSent } from "../chatview.js";

const pt = (x: number, y: number) => ({ x, y });
const counter = (id: string, x: number, order = x): Mark => ({ id, kind: "counter", color: "#f00", size: 20, at: pt(x, 0), order });
const rect = (id: string, a: [number, number], b: [number, number]): Mark => ({ id, kind: "rect", color: "#f00", width: 2, a: pt(...a), b: pt(...b) });

describe("annotate model", () => {
  it("a box is the same whichever way it was dragged", () => {
    expect(rectOf(pt(40, 30), pt(10, 90))).toEqual({ x: 10, y: 30, w: 30, h: 60 });
  });

  it("a click with a drag tool leaves no mark; a real drag, a counter and words do", () => {
    expect(worthKeeping(rect("r", [5, 5], [6, 6]))).toBe(false);
    expect(worthKeeping({ id: "a", kind: "arrow", color: "#f00", width: 2, a: pt(5, 5), b: pt(5, 30) })).toBe(true);
    expect(worthKeeping({ id: "p", kind: "pen", color: "#f00", width: 2, points: [pt(1, 1)] })).toBe(false);
    expect(worthKeeping({ id: "t", kind: "text", color: "#f00", size: 20, at: pt(1, 1), text: "  " })).toBe(false);
    expect(worthKeeping(counter("c", 1))).toBe(true);
  });

  it("numbered steps count in order, so removing one renumbers the rest", () => {
    const arrow: Mark = { id: "x", kind: "arrow", color: "#f00", width: 2, a: pt(0, 0), b: pt(9, 9) };
    const d: Doc = { marks: [counter("a", 1), arrow, counter("b", 2), counter("c", 3)], crop: null };
    expect([...counterNumbers(d.marks).values()]).toEqual([1, 2, 3]);
    expect(counterNumbers(removeMark(d, "b").marks).get("c")).toBe(2);
  });

  it("a step keeps its number when it is brought to the front or sent to the back; only the sequence decides", () => {
    const box = rect("box", [0, 0], [50, 50]);
    const d: Doc = { marks: [counter("a", 1), counter("b", 2), counter("c", 3), box], crop: null };
    const numbers = (x: Doc) => ["a", "b", "c"].map((id) => counterNumbers(x.marks).get(id));
    expect(numbers(reorder(d, "a", "front"))).toEqual([1, 2, 3]);
    expect(numbers(reorder(d, "c", "back"))).toEqual([1, 2, 3]);
    // Paint order is not step order: a step painted first can still be number 3.
    expect(counterNumbers([counter("z", 0, 30), counter("y", 0, 10), counter("x", 0, 20)]).get("z")).toBe(3);
  });

  it("a new step follows every existing one; Earlier/Later swap a step with its neighbour and leave the paint order", () => {
    const d: Doc = { marks: [counter("a", 1), counter("b", 2), counter("c", 3)], crop: null };
    expect(nextOrder(d.marks)).toBe(4);
    expect(nextOrder([])).toBe(1);
    const moved = shiftStep(d, "c", -1);
    expect(moved.marks.map((m) => m.id)).toEqual(["a", "b", "c"]);
    expect(["a", "b", "c"].map((id) => counterNumbers(moved.marks).get(id))).toEqual([1, 3, 2]);
    expect(shiftStep(d, "a", -1)).toBe(d);
    expect(shiftStep(d, "c", 1)).toBe(d);
  });

  it("undo steps back, redo forward, the same doc is no step, and a new step after undo drops the undone branch", () => {
    let h = historyOf({ marks: [], crop: null });
    h = commit(h, { marks: [counter("1", 1)], crop: null });
    expect(commit(h, current(h))).toBe(h);
    h = commit(h, { marks: [counter("1", 1), counter("2", 2)], crop: null });
    h = undo(h);
    expect(current(h).marks).toHaveLength(1);
    expect(current(redo(h)).marks).toHaveLength(2);
    h = commit(h, { marks: [counter("1", 1), counter("3", 3)], crop: null });
    expect(redo(h)).toEqual(h);
    expect(current(undo(undo(undo(h)))).marks).toEqual([]);
  });

  it("strokes grow with the image so a 5K screenshot gets lines as visible as a small crop", () => {
    expect(unitOf(300, 200)).toBe(2);
    expect(unitOf(5120, 2880)).toBe(11);
  });
});

describe("marks are objects: found, moved, reshaped, restyled, re-ordered", () => {
  const hollow = rect("box", [100, 100], [200, 160]);
  const dot = counter("dot", 150);

  it("hit testing takes the topmost mark, a hollow box by its outline first and then its inside", () => {
    const step: Mark = { id: "dot", kind: "counter", color: "#f00", size: 20, at: pt(150, 130), order: 1 };
    expect(hitTest([hollow, step], pt(150, 130), 3)?.id).toBe("dot");
    expect(hitTest([step, hollow], pt(150, 130), 3)?.id).toBe("dot");
    expect(hitTest([hollow], pt(101, 130), 3)?.id).toBe("box");
    expect(hitTest([hollow], pt(150, 130), 3)?.id).toBe("box");
    expect(hitTest([hollow], pt(260, 130), 3)).toBeNull();
    const line: Mark = { id: "l", kind: "line", color: "#f00", width: 2, a: pt(0, 0), b: pt(100, 100) };
    expect(hitTest([line], pt(50, 52), 3)?.id).toBe("l");
    expect(hitTest([line], pt(50, 70), 3)).toBeNull();
    const pen: Mark = { id: "p", kind: "pen", color: "#f00", width: 4, points: [pt(0, 0), pt(10, 0), pt(10, 10)] };
    expect(hitTest([pen], pt(11, 5), 2)?.id).toBe("p");
    const words: Mark = { id: "t", kind: "text", color: "#f00", size: 20, at: pt(10, 10), text: "hello" };
    expect(hitTest([words], pt(30, 20), 2)?.id).toBe("t");
  });

  it("moves every kind by the same offset", () => {
    expect(translate(hollow, 5, -5)).toMatchObject({ a: pt(105, 95), b: pt(205, 155) });
    expect(translate(dot, 1, 2)).toMatchObject({ at: pt(151, 2) });
    const pen: Mark = { id: "p", kind: "pen", color: "#f00", width: 2, points: [pt(0, 0), pt(4, 4)] };
    expect(translate(pen, 1, 1)).toMatchObject({ points: [pt(1, 1), pt(5, 5)] });
  });

  it("an arrow reshapes by its ends, a box by eight handles, a stroke or text scales by its corners", () => {
    const arrow: Mark = { id: "a", kind: "arrow", color: "#f00", width: 2, a: pt(0, 0), b: pt(100, 0) };
    expect(handlesOf(arrow).map((h) => h.h)).toEqual(["a", "b"]);
    expect(resizeMark(arrow, "b", pt(50, 60))).toMatchObject({ a: pt(0, 0), b: pt(50, 60) });
    const snapped = resizeMark(arrow, "b", pt(100, 90), true) as { b: { x: number; y: number } };
    expect(snapped.b.x).toBeCloseTo(snapped.b.y);
    expect(handlesOf(hollow)).toHaveLength(8);
    expect(resizeMark(hollow, "se", pt(250, 200))).toMatchObject({ a: pt(100, 100), b: pt(250, 200) });
    expect(resizeMark(hollow, "e", pt(50, 999))).toMatchObject({ a: pt(50, 100), b: pt(100, 160) });
    const words: Mark = { id: "t", kind: "text", color: "#f00", size: 20, at: pt(10, 10), text: "hi" };
    expect(handlesOf(words)).toHaveLength(4);
    const b = boundsOf(words);
    const bigger = resizeMark(words, "se", pt(b.x + b.w * 2, b.y + b.h * 2)) as Extract<Mark, { kind: "text" }>;
    expect(bigger.size).toBeCloseTo(40);
    expect(bigger.at).toEqual(pt(10, 10));
  });

  it("a box resized past its opposite edge flips and stays a box; ⇧ makes a square", () => {
    expect(resizeBox({ x: 10, y: 10, w: 20, h: 20 }, "w", pt(40, 0))).toEqual({ x: 30, y: 10, w: 10, h: 20 });
    const sq = resizeBox({ x: 0, y: 0, w: 10, h: 10 }, "se", pt(30, 12), true);
    expect(sq.w).toBe(sq.h);
    expect(snap45(pt(0, 0), pt(10, 1)).y).toBeCloseTo(0);
  });

  it("restyles what has a colour or size, leaves pixelate alone, and re-orders the stack", () => {
    expect(restyle(hollow, { color: "#00f", width: 9 })).toMatchObject({ color: "#00f", width: 9 });
    const px: Mark = { id: "px", kind: "pixelate", a: pt(0, 0), b: pt(9, 9) };
    expect(restyle(px, { color: "#00f" })).toBe(px);
    const d: Doc = { marks: [hollow, dot, px], crop: null };
    expect(reorder(d, "box", "front").marks.map((m) => m.id)).toEqual(["dot", "px", "box"]);
    expect(reorder(d, "px", "back").marks.map((m) => m.id)).toEqual(["px", "box", "dot"]);
    expect(reorder(d, "px", "front")).toBe(d);
  });

  it("a 6000 px screenshot is shown from a capped canvas; a small one at Retina sharpness; zoom walks fixed steps", () => {
    expect(backingScale(0.25, 2, 400, 300)).toBe(0.5);
    expect(backingScale(1, 2, 400, 300)).toBe(1);
    const big = backingScale(1, 2, 6000, 3400);
    expect(6000 * big * 3400 * big).toBeLessThanOrEqual(4096 * 4096 + 1);
    expect(zoomStep(1, 1)).toBe(1.5);
    expect(zoomStep(0.42, -1)).toBe(0.33);
    expect(zoomStep(4, 1)).toBe(4);
  });
});

describe("painting", () => {
  it("a highlight tints dark parts too: a multiply pass for light backgrounds, then a screen pass", () => {
    const calls: { op: string; alpha: number }[] = [];
    const ctx = { canvas: { width: 10, height: 10 }, globalAlpha: 1, globalCompositeOperation: "source-over" } as Record<string, unknown>;
    const handler: ProxyHandler<Record<string, unknown>> = {
      get: (o, k) => (k in o ? o[k as string] : k === "fillRect" ? () => calls.push({ op: String(o.globalCompositeOperation), alpha: Number(o.globalAlpha) }) : () => undefined),
      set: (o, k, v) => ((o[k as string] = v), true),
    };
    const hl: Mark = { id: "h", kind: "highlight", color: "#facc15", a: pt(1, 1), b: pt(8, 4) };
    paint(new Proxy(ctx, handler) as unknown as CanvasRenderingContext2D, {} as CanvasImageSource, [hl], { width: 10, height: 10 });
    expect(calls).toEqual([
      { op: "multiply", alpha: 0.38 },
      { op: "screen", alpha: HIGHLIGHT_SCREEN },
    ]);
  });
});

describe("image source", () => {
  it("names the type by the first bytes and encodes in chunks", () => {
    expect(mediaTypeOf(new Uint8Array([0xff, 0xd8, 0xff]))).toBe("image/jpeg");
    expect(mediaTypeOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe("image/png");
    const big = new Uint8Array(70_000).fill(65);
    expect(atob(base64Of(big))).toHaveLength(70_000);
  });
});

describe("matchSent", () => {
  it("a row takes the oldest unmatched message with its text and image count", () => {
    const sent = [
      { text: "look", shots: ["a"] },
      { text: "look", shots: ["b"] },
      { text: "two", shots: ["c", "d"] },
    ];
    expect(matchSent(sent, new Set(), { text: "look", images: 1 })).toBe(0);
    expect(matchSent(sent, new Set([0]), { text: " look ", images: 1 })).toBe(1);
    expect(matchSent(sent, new Set(), { text: "two", images: 1 })).toBe(-1);
    expect(matchSent(sent, new Set(), { text: "other", images: 1 })).toBe(-1);
  });
});

describe("arrow styles (owner, 2026-11-30, after CleanShot)", () => {
  const curved = (bend: number): ArrowMark => ({ id: "c", kind: "arrow", color: "#f00", width: 4, a: pt(0, 0), b: pt(200, 0), style: "curved", bend });

  it("the middle handle sits on the curve, and dragging it there gives back the same bend", () => {
    const c = curveControl(pt(0, 0), pt(200, 0), 40);
    const mid = curveAt(pt(0, 0), c, pt(200, 0), 0.5);
    expect(mid.x).toBeCloseTo(100);
    expect(Math.abs(mid.y)).toBeCloseTo(40);
    expect(bendFor(pt(0, 0), pt(200, 0), mid)).toBeCloseTo(40);
    expect(handlesOf(curved(40)).map((h) => h.h)).toEqual(["a", "b", "c"]);
    expect((handlesOf(curved(40)).find((h) => h.h === "c")!.at.x)).toBeCloseTo(100);
    const bent = resizeMark(curved(40), "c", pt(100, -70)) as { bend: number };
    expect(Math.abs(bent.bend)).toBeCloseTo(70);
  });

  it("a bent arrow is hit along its curve, not along the straight line under it; its bounds take the bulge", () => {
    const m = curved(60);
    const onCurve = pathOf(m)[12];
    expect(hitTest([m], onCurve, 2)?.id).toBe("c");
    expect(hitTest([m], pt(100, 0), 2)).toBeNull();
    expect(boundsOf(m).h).toBeGreaterThan(50);
    expect(boundsOf({ ...m, style: "straight" } satisfies ArrowMark).h).toBe(0);
  });

  it("restyling to curved bends a straight arrow by a fifth of its length; other styles keep it straight", () => {
    const straight: Mark = { id: "s", kind: "arrow", color: "#f00", width: 4, a: pt(0, 0), b: pt(100, 0) };
    expect(restyle(straight, { arrow: "curved" })).toMatchObject({ style: "curved", bend: defaultBend(pt(0, 0), pt(100, 0)) });
    expect(defaultBend(pt(0, 0), pt(100, 0))).toBeCloseTo(20);
    expect(handlesOf(restyle(straight, { arrow: "double" })).map((h) => h.h)).toEqual(["a", "b"]);
    const line: Mark = { id: "l", kind: "line", color: "#f00", width: 4, a: pt(0, 0), b: pt(100, 0) };
    expect(restyle(line, { arrow: "curved" })).toBe(line);
  });
});

describe("textBand: the highlighter fits the text line it was drawn over", () => {
  const rows = (n: number, inked: Array<[number, number]>, v = 40) => Array.from({ length: n }, (_, i) => (inked.some(([a, b]) => i >= a && i <= b) ? v : 1));

  it("takes the inked band around the middle, bridges a descender's gap, pads a little", () => {
    const ink = rows(60, [[22, 34], [37, 38]]);
    expect(textBand(ink)).toEqual({ top: 19, bottom: 41 }); // 22–38 bridged, padded by a fifth of its 17 rows
  });

  it("picks the line nearest the middle when the drag spans two lines", () => {
    const ink = rows(80, [[5, 15], [42, 54]]);
    const band = textBand(ink)!;
    expect(band.top).toBeGreaterThan(30);
    expect(band.bottom).toBeLessThan(62);
  });

  it("an area without text-like contrast is left as drawn", () => {
    expect(textBand(rows(40, []).map(() => 0))).toBeNull();
    expect(textBand([])).toBeNull();
  });
});
