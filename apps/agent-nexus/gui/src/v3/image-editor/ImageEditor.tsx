/** An attached image, opened as a sub-view of its session tab (owner, 2026-11-29: "like Arena — not a modal,
 *  a sub-view of the tab") to look at again and mark up: arrows, boxes, lines, pen, highlights, text,
 *  numbered steps, pixelate/blur to hide a part, spotlight, crop. Everything drawn stays an object: click to
 *  select, drag to move, handles to reshape, Delete to remove, double-click a text to edit it; undo covers
 *  all of it. A message goes along with Send. The original is never changed: "Use in message" and "Send"
 *  hand over a new PNG. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowDown01, ArrowUp01, BringToFront, Check, Circle, ClipboardCopy, Copy, Crop, Download, Droplets, Flashlight, Grid3x3, Hash, Highlighter, Image as ImageIcon, Maximize, Minus, MousePointer2, MoveUpRight, Pencil, Redo2, Send, Square, SquareTerminal, Trash2, Type, Undo2, ZoomIn, ZoomOut } from "lucide-react";

import { cn } from "./cn.js";
import { Button, IconButton, Kbd, SubviewBar, t, tp } from "./host.js";
import { DockZones, Grip, Panel, Sep, dropTarget, isVertical, stopDown, turned, useBarsPlace, useInset, type BarsPlace, type Dock } from "./bars.js";
import { copyEditedImage, exportEditedImage } from "./image-source.js";
import {
  FONT_FAMILY,
  LINE_HEIGHT,
  addMark,
  backingScale,
  boundsOf,
  canRedo,
  canUndo,
  clampPt,
  counterNumbers,
  commit,
  contains,
  current,
  estimateWidth,
  exportPng,
  findMark,
  handlePoint,
  handlesOf,
  hasColor,
  historyOf,
  hitTest,
  hits,
  moveRectWithin,
  newId,
  nextOrder,
  outlineFor,
  paint,
  rectOf,
  redo,
  removeMark,
  reorder,
  replaceMark,
  reshapeOf,
  resizeBox,
  resizeMark,
  restyle,
  shiftStep,
  snap45,
  squareFrom,
  textFont,
  translate,
  undo,
  unitOf,
  worthKeeping,
  zoomStep,
  BOX_HANDLES,
  type Doc,
  type ArrowStyle,
  type Handle,
  type History,
  type Kind,
  type Mark,
  type Measure,
  type Pt,
  type Rect,
  type Tool,
  ARROW_STYLES,
  pathOf,
  defaultBend,
  textBand,
} from "./annotate.js";

export const COLORS = ["#ef4444", "#f97316", "#facc15", "#22c55e", "#3b82f6", "#a855f7", "#ffffff", "#111111"] as const;
const COLOR_KEY = { "#ef4444": "imageEditor.color.red", "#f97316": "imageEditor.color.orange", "#facc15": "imageEditor.color.yellow", "#22c55e": "imageEditor.color.green", "#3b82f6": "imageEditor.color.blue", "#a855f7": "imageEditor.color.purple", "#ffffff": "imageEditor.color.white", "#111111": "imageEditor.color.black" } as const;
const colorName = (c: string): string => t(COLOR_KEY[c as keyof typeof COLOR_KEY]);
type Size = "s" | "m" | "l";
const SIZES: readonly Size[] = ["s", "m", "l"];
const SIZE_KEY = { s: "imageEditor.size.thin", m: "imageEditor.size.medium", l: "imageEditor.size.thick" } as const;
/** In stroke units (`unitOf`), so a preset looks the same on any image. */
const STROKE: Record<Size, number> = { s: 1, m: 2, l: 3.5 };
const TEXT: Record<Size, number> = { s: 6, m: 9, l: 13 };
const COUNTER: Record<Size, number> = { s: 12, m: 18, l: 27 };
/** The highlighter's own default; its colour is kept apart from the other tools'. */
const HIGHLIGHT_DEFAULT = "#facc15";

export const TOOLS: { id: Tool; key: string; icon: ReactNode }[] = [
  { id: "select", key: "v", icon: <MousePointer2 /> },
  { id: "arrow", key: "a", icon: <MoveUpRight /> },
  { id: "rect", key: "r", icon: <Square /> },
  { id: "ellipse", key: "o", icon: <Circle /> },
  { id: "line", key: "l", icon: <Minus /> },
  { id: "pen", key: "p", icon: <Pencil /> },
  { id: "highlight", key: "h", icon: <Highlighter /> },
  { id: "text", key: "t", icon: <Type /> },
  { id: "counter", key: "n", icon: <Hash /> },
  { id: "pixelate", key: "x", icon: <Grid3x3 /> },
  { id: "blur", key: "b", icon: <Droplets /> },
  { id: "spotlight", key: "s", icon: <Flashlight /> },
  { id: "crop", key: "c", icon: <Crop /> },
];
/** The tool bar's groups (design draft): select · shapes · text and steps · highlighter · hide · crop. */
const TOOL_GROUPS: Tool[][] = [["select"], ["arrow", "rect", "ellipse", "line", "pen"], ["text", "counter"], ["highlight"], ["pixelate", "blur", "spotlight"], ["crop"]];
const ARROW_KEY = { straight: "imageEditor.arrow.straight", open: "imageEditor.arrow.open", double: "imageEditor.arrow.double", curved: "imageEditor.arrow.curved" } as const satisfies Record<ArrowStyle, string>;

/** The highlighter's text line: each pixel row's contrast over the drawn area, read from the image itself (at most
 *  600 px wide, so a 6K screenshot stays quick). Null where the pixels cannot be read (no canvas). */
function inkRows(img: CanvasImageSource, r: Rect): number[] | null {
  try {
    const w = Math.max(1, Math.min(600, Math.round(r.w)));
    const h = Math.max(1, Math.round(r.h));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const rows: number[] = [];
    for (let y = 0; y < h; y++) {
      let sum = 0;
      let sq = 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const l = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        sum += l;
        sq += l * l;
      }
      const mean = sum / w;
      rows.push(Math.sqrt(Math.max(0, sq / w - mean * mean)));
    }
    return rows;
  } catch {
    return null;
  }
}

/** A highlight fitted to the text line under it; as drawn when it covers no text or already fits. */
function snapToText(m: Mark, img: CanvasImageSource): Mark {
  if (m.kind !== "highlight") return m;
  const r = rectOf(m.a, m.b);
  if (r.h < 6) return m;
  const ink = inkRows(img, r);
  const band = ink && textBand(ink);
  if (!band) return m;
  const top = r.y + band.top;
  const bottom = r.y + band.bottom + 1;
  if (bottom - top >= r.h * 0.9) return m;
  return { ...m, a: { x: r.x, y: top }, b: { x: r.x + r.w, y: bottom } };
}

/** The arrow's four looks, drawn as small icons so they read at a glance. */
function ArrowStylePicker({ value, onPick, label = t("imageEditor.arrowStyle") }: { value: ArrowStyle; onPick: (a: ArrowStyle) => void; label?: string }) {
  const icon: Record<ArrowStyle, ReactNode> = {
    straight: <path d="M3 13 L13 3 M13 3 L7 4 L12 9 Z" fill="currentColor" />,
    open: <path d="M3 13 L13 3 M8 3 L13 3 L13 8" fill="none" />,
    double: <path d="M4 12 L12 4 M12 4 L7 5 L11 9 Z M4 12 L9 11 L5 7 Z" fill="currentColor" />,
    curved: <path d="M3 13 Q3 4 13 4 M13 4 L9 1.5 L9.5 6.5 Z" fill="none" />,
  };
  return (
    <span role="radiogroup" aria-label={label} className="inline-flex items-center gap-0.5">
      {ARROW_STYLES.map((a) => (
        <button key={a} type="button" role="radio" aria-checked={value === a} aria-label={t(ARROW_KEY[a])} title={t(ARROW_KEY[a])} onClick={() => onPick(a)} className={cn("inline-flex size-7 items-center justify-center rounded-md", value === a ? "bg-ac-brand-tint text-ac-brand-text" : "text-ac-soft hover:bg-ac-raise hover:text-ac-text")}>
          <svg viewBox="0 0 16 16" className="size-4" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            {icon[a]}
          </svg>
        </button>
      ))}
    </span>
  );
}

const CURSOR: Record<Handle, string> = { a: "move", b: "move", c: "move", nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };
const HANDLE_KEY = { a: "imageEditor.handle.a", b: "imageEditor.handle.b", c: "imageEditor.handle.c", nw: "imageEditor.handle.nw", n: "imageEditor.handle.n", ne: "imageEditor.handle.ne", e: "imageEditor.handle.e", se: "imageEditor.handle.se", s: "imageEditor.handle.s", sw: "imageEditor.handle.sw", w: "imageEditor.handle.w" } as const satisfies Record<Handle, string>;

export interface ImageEditorProps {
  /** A data URL. */
  src: string;
  name: string;
  /** The session the sub-view belongs to, for "Back to …". */
  parentTitle: string;
  /** Back to the chat; with marks drawn, asks first. */
  onBack: () => void;
  /** Put the edited image back where it came from (the composer's chip). PNG base64, no `data:` prefix. */
  onApply?: (png: string) => void;
  /** Send the edited image with a message; absent where nothing can be sent. `submit` is true for ⌘↵: in a
   *  terminal that also presses Enter, in a chat it changes nothing. */
  onSend?: (text: string, png: string, submit: boolean) => void;
  /** Where Send goes (design draft, 2026-11-30): the chat ("Send to session", with Copy and Save to
   *  Downloads) or a hosted terminal ("Type into terminal", "Paste path only"). */
  target?: "session" | "terminal";
  /** Where the marks and the message are kept while the view is away (another tab, a remount): the same key
   *  brings them back. Back with "Discard marks", Send and Use in message clear it. */
  draftKey?: string;
  /** Marks to start with when there is no draft and the image is not one this editor made (the design canvas, or the
   *  marks kept with a clip). */
  seed?: Doc;
  /** Hears the marks after every committed change (a drag once it is let go, undo and redo too), as objects — for a
   *  host that keeps them, such as beside a clip. Not called for the marks the editor opened with. */
  onMarks?: (doc: Doc) => void;
  /** The design canvas: a mark shown selected (with the select tool) and where the bars start, not stored. */
  showcase?: { selected?: string; bars?: BarsPlace };
}

/** Unfinished edits by `draftKey`. Marks only — the image itself stays with whoever opened the editor. */
interface Draft {
  hist: History;
  message: string;
}
const drafts = new Map<string, Draft>();
const DRAFTS_KEPT = 12;
function keepDraft(key: string, d: Draft) {
  drafts.delete(key);
  drafts.set(key, d);
  // The oldest go first; a dozen half-marked screenshots is more than anyone comes back to.
  while (drafts.size > DRAFTS_KEPT) drafts.delete(drafts.keys().next().value as string);
}
/** Images this editor made, by the PNG it handed over: the image it was drawn on and its marks. Opening that PNG
 *  again opens the original with the marks still objects — movable, and numbered steps go on counting — instead
 *  of marks baked into pixels that a new step would number from 1 again. */
interface Origin {
  src: string;
  doc: Doc;
}
const origins = new Map<string, Origin>();
const ORIGINS_KEPT = 8;
/** Tells one PNG from another without hashing megabytes of base64. Pure. */
const pngKey = (b64: string) => `${b64.length}:${b64.slice(0, 64)}:${b64.slice(-64)}`;
function rememberOrigin(png: string, o: Origin) {
  const k = pngKey(png);
  origins.delete(k);
  origins.set(k, o);
  while (origins.size > ORIGINS_KEPT) origins.delete(origins.keys().next().value as string);
}
/** Where an image (data URL) came from, if this editor made it. */
export const originOf = (src: string): Origin | null => origins.get(pngKey(src.slice(src.indexOf(",") + 1))) ?? null;
/** For tests. */
export const forgetOrigins = () => origins.clear();

/** For tests and for callers that know a draft is finished. */
export const dropDraft = (key: string) => void drafts.delete(key);
export const hasDraft = (key: string) => drafts.has(key);

type Drag =
  | { kind: "draw"; id: string; tool: Tool; start: Pt }
  | { kind: "move"; orig: Mark; start: Pt; moved: boolean; editOnClick: boolean }
  | { kind: "resize"; orig: Mark; handle: Handle }
  | { kind: "crop-new"; start: Pt }
  | { kind: "crop-move"; orig: Rect; start: Pt }
  | { kind: "crop-resize"; orig: Rect; handle: Handle }
  | { kind: "text-new"; at: Pt };

/** Text being typed: a new one (not yet a mark) or an existing mark, hidden from the canvas meanwhile. */
interface Typing {
  id: string;
  isNew: boolean;
  at: Pt;
  color: string;
  size: number;
  text: string;
}

/** The preset closest to a mark's own width or size. Pure. */
function sizeOfMark(m: Mark, u: number): Size | null {
  const val = m.kind === "text" ? m.size : m.kind === "counter" ? m.size : "width" in m ? m.width : null;
  if (val === null) return null;
  const table = m.kind === "text" ? TEXT : m.kind === "counter" ? COUNTER : STROKE;
  return SIZES.reduce((best, s) => (Math.abs(table[s] * u - val) < Math.abs(table[best] * u - val) ? s : best), "m" as Size);
}

/** A canvas-backed text measure; jsdom and old webviews fall back to an estimate. */
function useMeasure(): Measure {
  return useMemo(() => {
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
    } catch {
      ctx = null;
    }
    return (line, size) => {
      if (ctx && typeof ctx.measureText === "function") {
        ctx.font = textFont(size);
        const w = ctx.measureText(line)?.width;
        if (typeof w === "number" && Number.isFinite(w) && w > 0) return w;
      }
      return estimateWidth(line, size);
    };
  }, []);
}

const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable);

export function ImageEditor({ src, name, parentTitle, onBack, onApply, onSend, draftKey, seed, onMarks, target = "session", showcase }: ImageEditorProps) {
  const measure = useMeasure();
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  // An image this editor made opens on the one it was drawn on, with its marks as objects again.
  const origin = useMemo(() => originOf(src), [src]);
  const drawnOn = origin?.src ?? src;
  useEffect(() => {
    let alive = true;
    setImg(null);
    setFailed(false);
    const i = new Image();
    i.decoding = "async";
    i.onload = () => alive && setImg(i);
    i.onerror = () => alive && setFailed(true);
    i.src = drawnOn;
    return () => {
      alive = false;
    };
  }, [drawnOn]);
  const W = img?.naturalWidth ?? 1;
  const H = img?.naturalHeight ?? 1;
  const u = unitOf(W, H);

  // The document: committed history, plus the live doc of a drag in progress (committed on release).
  const [hist, setHist] = useState<History>(() => (draftKey && drafts.get(draftKey)?.hist) || historyOf(origin?.doc ?? seed ?? { marks: [], crop: null }));
  const [live, setLiveState] = useState<Doc | null>(null);
  const liveRef = useRef<Doc | null>(null);
  const setLive = (d: Doc | null) => {
    liveRef.current = d;
    setLiveState(d);
  };
  const base = current(hist);
  const doc = live ?? base;
  const docRef = useRef(doc);
  docRef.current = doc;
  const change = useCallback((fn: (d: Doc) => Doc) => setHist((h) => commit(h, fn(current(h)))), []);
  const onMarksRef = useRef(onMarks);
  onMarksRef.current = onMarks;
  const reported = useRef(base);
  useEffect(() => {
    if (base === reported.current) return;
    reported.current = base;
    onMarksRef.current?.(base);
  }, [base]);

  const [tool, setTool] = useState<Tool>(showcase?.selected ? "select" : "arrow");
  const [color, setColor] = useState<string>(COLORS[0]);
  const [size, setSize] = useState<Size>("m");
  const [hlColor, setHlColor] = useState<string>(HIGHLIGHT_DEFAULT);
  const [arrowStyle, setArrowStyle] = useState<ArrowStyle>("straight");
  const [selId, setSelIdState] = useState<string | null>(showcase?.selected ?? null);
  /** How the selection came about: picked on purpose (click, Tab, ⌘-click) or just drawn. A mark only just
   *  drawn takes colour, size and Delete, but not the next drag — that starts the next mark, even on its tip. */
  const [selBy, setSelBy] = useState<"pick" | "drawn">("pick");
  const setSelId = (id: string | null, by: "pick" | "drawn" = "pick") => {
    setSelIdState(id);
    setSelBy(by);
  };
  const sel = findMark(doc, selId);
  const [typing, setTypingState] = useState<Typing | null>(null);
  const typingRef = useRef<Typing | null>(null);
  const setTyping = (t: Typing | null) => {
    typingRef.current = t;
    setTypingState(t);
  };
  const [message, setMessage] = useState(() => (draftKey && drafts.get(draftKey)?.message) || "");
  const finished = useRef(false);
  useEffect(() => {
    if (!draftKey || finished.current) return;
    if (canUndo(hist) || message) keepDraft(draftKey, { hist, message });
    else drafts.delete(draftKey);
  }, [draftKey, hist, message]);
  const done = () => {
    finished.current = true;
    if (draftKey) drafts.delete(draftKey);
  };
  // Leaving without Back (another tab, the chat closing) keeps a text still being typed, too.
  const histRef = useRef(hist);
  histRef.current = hist;
  const messageRef = useRef(message);
  messageRef.current = message;
  useEffect(
    () => () => {
      if (!draftKey || finished.current) return;
      let h = histRef.current;
      const t = typingRef.current;
      const text = t?.text.replace(/\s+$/, "") ?? "";
      if (t && text.trim()) {
        const d = current(h);
        const mark: Mark = { id: t.id, kind: "text", color: t.color, size: t.size, at: t.at, text };
        h = commit(h, findMark(d, t.id) ? replaceMark(d, mark) : addMark(d, mark));
      }
      if (canUndo(h) || messageRef.current) keepDraft(draftKey, { hist: h, message: messageRef.current });
    },
    [draftKey],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [cursor, setCursor] = useState("crosshair");
  const drag = useRef<Drag | null>(null);

  // View: fitted into the stage, or a zoom the user picked; the stage scrolls when the image is larger.
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measureRoom = () => {
      const cs = getComputedStyle(el.firstElementChild ?? el);
      const px = (v: string) => parseFloat(v) || 0;
      setRoom({ w: el.clientWidth - px(cs.paddingLeft) - px(cs.paddingRight), h: el.clientHeight - px(cs.paddingTop) - px(cs.paddingBottom) });
    };
    measureRoom();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measureRoom);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const fit = img && room.w > 0 && room.h > 0 ? Math.min(1, room.w / W, room.h / H) : 1;
  const view = zoom === "fit" ? fit : zoom;
  const viewRef = useRef(view);
  viewRef.current = view;
  const cssW = Math.max(1, Math.round(W * view));
  const cssH = Math.max(1, Math.round(H * view));
  const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
  const bscale = backingScale(view, dpr, W, H);
  const tol = 6 / view;

  const canvas = useRef<HTMLCanvasElement>(null);
  /** The image point under a pointer. */
  const toImage = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r) return { x: 0, y: 0 };
    return { x: ((e.clientX - r.left) * W) / (r.width || 1), y: ((e.clientY - r.top) * H) / (r.height || 1) };
  };

  // Zooming keeps the point under the pointer (or the stage's centre) where it was.
  const anchor = useRef<{ client: Pt; at: Pt } | null>(null);
  const zoomTo = useCallback((z: number, client?: Pt) => {
    const el = stage.current;
    const c = canvas.current;
    const next = Math.min(4, Math.max(0.05, z));
    if (el && c) {
      const sr = el.getBoundingClientRect();
      const at = client ?? { x: sr.left + sr.width / 2, y: sr.top + sr.height / 2 };
      const r = c.getBoundingClientRect();
      const v = viewRef.current;
      anchor.current = { client: at, at: { x: (at.x - r.left) / v, y: (at.y - r.top) / v } };
    }
    setZoom(next);
  }, []);
  useLayoutEffect(() => {
    const a = anchor.current;
    anchor.current = null;
    const el = stage.current;
    const c = canvas.current;
    if (!a || !el || !c) return;
    const r = c.getBoundingClientRect();
    el.scrollLeft += r.left + a.at.x * view - a.client.x;
    el.scrollTop += r.top + a.at.y * view - a.client.y;
  }, [view]);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // ⌘/Ctrl + wheel, and the trackpad's pinch (which arrives as Ctrl + wheel), zoom.
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomTo(viewRef.current * Math.exp(-e.deltaY * 0.01), { x: e.clientX, y: e.clientY });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomTo]);

  // Paint at the shown size (sharp on Retina, capped for huge images); while dragging, once per frame.
  const frame = useRef(0);
  const hidden = typing && !typing.isNew ? typing.id : null;
  useLayoutEffect(() => {
    const c = canvas.current;
    if (!c || !img) return;
    const bw = Math.max(1, Math.round(W * bscale));
    const bh = Math.max(1, Math.round(H * bscale));
    if (c.width !== bw) c.width = bw;
    if (c.height !== bh) c.height = bh;
    const draw = () => {
      frame.current = 0;
      const ctx = c.getContext("2d");
      if (!ctx) return;
      paint(ctx, img, doc.marks, { width: W, height: H, scale: bscale, hide: hidden });
      const crop = doc.crop;
      if (crop) {
        ctx.save();
        ctx.setTransform(bscale, 0, 0, bscale, 0, 0);
        ctx.fillStyle = "rgba(0,0,0,0.6)";
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.rect(crop.x, crop.y, crop.w, crop.h);
        ctx.fill("evenodd");
        ctx.setLineDash([3 / view, 3 / view]);
        ctx.lineWidth = 1.5 / view;
        ctx.strokeStyle = "#ffffff";
        ctx.strokeRect(crop.x, crop.y, crop.w, crop.h);
        ctx.restore();
      }
    };
    if (live && typeof requestAnimationFrame === "function") frame.current = requestAnimationFrame(draw);
    else draw();
    return () => {
      if (frame.current && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [img, doc, live, hidden, bscale, W, H, view]);

  const focusStage = () => stage.current?.focus({ preventScroll: true });
  // The thumbnail that opened the view is hidden now: put the keyboard on the image, so shortcuts work at once.
  useEffect(() => {
    if (img) stage.current?.focus({ preventScroll: true });
  }, [img]);

  const selectMark = (m: Mark | null) => {
    setSelId(m?.id ?? null);
    if (!m) return;
    // A highlight has its own default colour, so picking one does not turn the next arrow yellow.
    if (m.kind === "highlight") setHlColor(m.color);
    else if (hasColor(m.kind) && "color" in m) setColor(m.color);
    const s = sizeOfMark(m, u);
    if (s) setSize(s);
  };
  /** The colour the panel shows and sets: the highlighter's own while a highlight is selected or about to be drawn. */
  const forHighlight = sel ? sel.kind === "highlight" : tool === "highlight";
  const shownColor = forHighlight ? hlColor : color;

  // ---- Text ----
  const textBox = useRef<HTMLTextAreaElement>(null);
  const openedAt = useRef(0);
  const commitText = (refocus = false) => {
    const t = typingRef.current;
    if (!t) return;
    setTyping(null);
    const text = t.text.replace(/\s+$/, "");
    if (!text.trim()) {
      // Emptied: an existing text goes away (one undo step brings it back); a new one was never there.
      if (!t.isNew) {
        change((d) => removeMark(d, t.id));
        setSelId(null);
      }
    } else {
      const mark: Mark = { id: t.id, kind: "text", color: t.color, size: t.size, at: t.at, text };
      change((d) => {
        const old = findMark(d, t.id);
        if (!old) return addMark(d, mark);
        if (old.kind === "text" && old.text === text && old.color === t.color && old.size === t.size) return d;
        return replaceMark(d, mark);
      });
      setSelId(t.id, "drawn");
    }
    if (refocus) focusStage();
  };
  const startEdit = (m: Mark) => {
    if (m.kind !== "text") return;
    selectMark(m);
    setTyping({ id: m.id, isNew: false, at: m.at, color: m.color, size: m.size, text: m.text });
  };
  const startNewText = (p: Pt) => {
    const sz = TEXT[size] * u;
    // The click lands in the middle of the first line, where the caret shows.
    const at = clampPt({ x: p.x, y: p.y - (sz * LINE_HEIGHT) / 2 }, W, H);
    setSelId(null);
    setTyping({ id: newId(), isNew: true, at, color, size: sz, text: "" });
  };
  useEffect(() => {
    if (!typing) return;
    const el = textBox.current;
    if (!el) return;
    openedAt.current = typeof performance !== "undefined" ? performance.now() : Date.now();
    el.focus({ preventScroll: true });
    const n = el.value.length;
    el.setSelectionRange?.(n, n);
    // Only when a new text opens or another is picked: typing changes `typing` on every key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typing?.id]);
  const onTextBlur = () => {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    // A webview that moves focus right after the click that opened the text must not throw the text away.
    if (now - openedAt.current < 250) {
      setTimeout(() => textBox.current?.focus({ preventScroll: true }), 0);
      return;
    }
    commitText(false);
  };

  // ---- Drawing ----
  function markFor(t: Tool, a: Pt, b: Pt, id: string, shift = false): Mark {
    const width = STROKE[size] * u;
    if (t === "pen") return { id, kind: "pen", color, width, points: [a] };
    if (t === "line") return { id, kind: t, color, width, a, b: shift ? snap45(a, b) : b };
    if (t === "arrow") {
      const end = shift ? snap45(a, b) : b;
      return { id, kind: t, color, width, a, b: end, style: arrowStyle, ...(arrowStyle === "curved" ? { bend: defaultBend(a, end) } : {}) };
    }
    const bb = shift ? squareFrom(a, b) : b;
    if (t === "highlight") return { id, kind: "highlight", color: hlColor, a, b: bb };
    if (t === "pixelate" || t === "blur" || t === "spotlight") return { id, kind: t, a, b: bb };
    return { id, kind: t === "ellipse" ? "ellipse" : "rect", color, width, a, b: bb };
  }

  const capture = (e: ReactPointerEvent<HTMLElement>) => {
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      /* not an active pointer (synthetic events) */
    }
  };
  const release = (e: ReactPointerEvent<HTMLElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
  };

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!img || e.button !== 0) return;
    // No default: the click must not take focus away from a text that is about to open.
    e.preventDefault();
    if (typingRef.current) return commitText(true);
    const p = clampPt(toImage(e), W, H);
    const handle = (e.target as Element | null)?.closest?.("[data-handle]")?.getAttribute("data-handle") ?? null;
    capture(e);
    focusStage();
    if (handle?.startsWith("crop:") && doc.crop) return void (drag.current = { kind: "crop-resize", orig: doc.crop, handle: handle.slice(5) as Handle });
    // ⌘ (Ctrl) held picks and moves marks with any tool, as the Select tool does.
    const picking = tool === "select" || e.metaKey || e.ctrlKey;
    const grabbed = !!sel && (picking || selBy === "pick");
    if (handle && sel && grabbed) return void (drag.current = { kind: "resize", orig: sel, handle: handle as Handle });
    if (tool === "crop") {
      drag.current = doc.crop && contains(doc.crop, p) ? { kind: "crop-move", orig: doc.crop, start: p } : { kind: "crop-new", start: p };
      return;
    }
    let target: Mark | null = null;
    if (picking) target = hitTest(doc.marks, p, tol, measure);
    else if (tool === "text") {
      const t = hitTest(doc.marks, p, tol, measure);
      if (t?.kind === "text") target = t;
    }
    // With a drawing tool, a mark picked on purpose can still be dragged by its own stroke; one only just
    // drawn cannot, so a second arrow can start on the first one's tip.
    if (!target && sel && selBy === "pick" && hits(sel, p, tol, true, measure)) target = sel;
    if (target) {
      selectMark(target);
      drag.current = { kind: "move", orig: target, start: p, moved: false, editOnClick: tool === "text" && target.kind === "text" };
      return;
    }
    if (picking) {
      setSelId(null);
      drag.current = null;
      return;
    }
    if (tool === "text") return void (drag.current = { kind: "text-new", at: p });
    if (tool === "counter") {
      const id = newId();
      change((d) => addMark(d, { id, kind: "counter", color, size: COUNTER[size] * u, at: p, order: nextOrder(d.marks) }));
      setSelId(id, "drawn");
      drag.current = null;
      return;
    }
    const m = markFor(tool, p, p, newId());
    drag.current = { kind: "draw", id: m.id, tool, start: p };
    setSelId(null);
    setLive(addMark(base, m));
  };

  const cursorAt = (p: Pt, mod: boolean): string => {
    if (tool === "crop") return doc.crop && contains(doc.crop, p) ? "move" : "crosshair";
    if (tool === "select" || mod) return hitTest(doc.marks, p, tol, measure) ? "move" : "default";
    if (tool === "text") return hitTest(doc.marks, p, tol, measure)?.kind === "text" ? "move" : "text";
    return sel && selBy === "pick" && hits(sel, p, tol, true, measure) ? "move" : "crosshair";
  };

  const moveH = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!img) return;
    const d = drag.current;
    const p = clampPt(toImage(e), W, H);
    if (!d) {
      const c = cursorAt(p, e.metaKey || e.ctrlKey);
      if (c !== cursor) setCursor(c);
      return;
    }
    const from = liveRef.current ?? base;
    switch (d.kind) {
      case "draw": {
        const cur = findMark(from, d.id);
        if (!cur) return;
        if (cur.kind === "pen") {
          const last = cur.points[cur.points.length - 1];
          if (Math.hypot(p.x - last.x, p.y - last.y) * view < 1) return;
          return setLive(replaceMark(from, { ...cur, points: [...cur.points, p] }));
        }
        return setLive(replaceMark(from, markFor(d.tool, d.start, p, d.id, e.shiftKey)));
      }
      case "move": {
        const dx = p.x - d.start.x;
        const dy = p.y - d.start.y;
        if (!d.moved && Math.hypot(dx, dy) * view < 3) return;
        d.moved = true;
        return setLive(replaceMark(base, translate(d.orig, dx, dy)));
      }
      case "resize":
        return setLive(replaceMark(base, resizeMark(d.orig, d.handle, p, e.shiftKey, measure)));
      case "crop-new":
        return setLive({ ...base, crop: rectOf(d.start, p) });
      case "crop-move":
        return setLive({ ...base, crop: moveRectWithin(d.orig, p.x - d.start.x, p.y - d.start.y, W, H) });
      case "crop-resize":
        return setLive({ ...base, crop: resizeBox(d.orig, d.handle, p) });
      case "text-new":
        return;
    }
  };

  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    release(e);
    const d = drag.current;
    drag.current = null;
    const l = liveRef.current;
    setLive(null);
    if (!d) return;
    const keep = (next: Doc | null) => next && setHist((h) => commit(h, next));
    switch (d.kind) {
      case "text-new":
        return startNewText(d.at);
      case "move":
        if (!d.moved) return void (d.editOnClick && startEdit(d.orig));
        return void keep(l);
      case "draw": {
        const m = l && findMark(l, d.id);
        if (l && m && worthKeeping(m)) {
          // The highlighter takes the height of the text line it was drawn over, as CleanShot's does.
          const snapped = m.kind === "highlight" && img ? snapToText(m, img) : m;
          keep(snapped === m ? l : replaceMark(l, snapped));
          setSelId(d.id, "drawn");
        }
        return;
      }
      case "resize":
        return void keep(l);
      case "crop-new":
      case "crop-move":
      case "crop-resize":
        if (l?.crop && l.crop.w >= 8 && l.crop.h >= 8) keep(l);
        return;
    }
  };
  const cancelDrag = () => {
    drag.current = null;
    setLive(null);
  };

  // ---- Commands ----
  const pickTool = (t: Tool) => {
    commitText();
    cancelDrag();
    setTool(t);
  };
  const deleteSel = () => {
    if (!sel) return;
    change((d) => removeMark(d, sel.id));
    setSelId(null);
  };
  const duplicateSel = () => {
    if (!sel) return;
    const id = newId();
    // A copied step is a new step: it takes the next number, and the original keeps its own.
    change((d) => {
      const moved = translate(sel, 6 * u, 6 * u);
      return addMark(d, moved.kind === "counter" ? { ...moved, id, order: nextOrder(d.marks) } : { ...moved, id });
    });
    setSelId(id);
  };
  const shiftSel = (dir: -1 | 1) => sel?.kind === "counter" && change((d) => shiftStep(d, sel.id, dir));
  /** ⌥ + arrow keys: the mark's end (an arrow's tip, a box's bottom-right corner) moves, so it grows or shrinks. */
  const resizeByKey = (dx: number, dy: number) => {
    if (!sel) return;
    const h: Handle = reshapeOf(sel.kind) === "ends" ? "b" : "se";
    const at = reshapeOf(sel.kind) === "ends" && "b" in sel ? sel.b : handlePoint(boundsOf(sel, measure), "se");
    change((d) => {
      const m = findMark(d, sel.id);
      return m ? replaceMark(d, resizeMark(m, h, clampPt({ x: at.x + dx, y: at.y + dy }, W, H), false, measure)) : d;
    });
  };
  /** Tab / ⇧Tab walk the marks from the bottom of the stack to the top; past the last, the keyboard moves on. */
  const cycle = (dir: 1 | -1): boolean => {
    const ms = doc.marks;
    if (!ms.length) return false;
    const i = sel ? ms.findIndex((m) => m.id === sel.id) : dir > 0 ? -1 : ms.length;
    const j = i + dir;
    if (j < 0 || j >= ms.length) {
      setSelId(null);
      return false;
    }
    selectMark(ms[j]);
    return true;
  };
  const reorderSel = (to: "front" | "back") => sel && change((d) => reorder(d, sel.id, to));
  const nudge = (dx: number, dy: number) => sel && change((d) => replaceMark(d, translate(sel, dx, dy)));
  const pickArrow = (a: ArrowStyle) => {
    setArrowStyle(a);
    if (sel?.kind === "arrow") restyleSel({ arrow: a });
  };
  const restyleSel = (s: { color?: string; width?: number; size?: number; arrow?: ArrowStyle }) => {
    if (!sel) return;
    const id = sel.id;
    change((d) => {
      const m = findMark(d, id);
      if (!m) return d;
      const next = restyle(m, s);
      return next === m ? d : replaceMark(d, next);
    });
  };
  const pickColor = (c: string) => {
    if (forHighlight) setHlColor(c);
    else setColor(c);
    const t = typingRef.current;
    if (t) return setTyping({ ...t, color: c });
    if (sel && hasColor(sel.kind)) restyleSel({ color: c });
  };
  const pickSize = (s: Size) => {
    setSize(s);
    const t = typingRef.current;
    if (t) return setTyping({ ...t, size: TEXT[s] * u });
    if (!sel) return;
    if (sel.kind === "text") restyleSel({ size: TEXT[s] * u });
    else if (sel.kind === "counter") restyleSel({ size: COUNTER[s] * u });
    else restyleSel({ width: STROKE[s] * u });
  };
  const doUndo = () => {
    commitText();
    cancelDrag();
    setHist(undo);
  };
  const doRedo = () => {
    commitText();
    cancelDrag();
    setHist(redo);
  };

  const onKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (isField(e.target)) return;
    const onButton = e.target instanceof HTMLElement && e.target.tagName === "BUTTON";
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    const handled = () => (e.preventDefault(), e.stopPropagation());
    if (mod && k === "z") return handled(), e.shiftKey ? doRedo() : doUndo();
    if (mod && k === "y") return handled(), doRedo();
    if (mod && (k === "=" || k === "+")) return handled(), zoomTo(zoomStep(view, 1));
    if (mod && k === "-") return handled(), zoomTo(zoomStep(view, -1));
    if (mod && k === "0") return handled(), setZoom("fit");
    if (mod && k === "d" && sel) return handled(), duplicateSel();
    if (mod && e.key === "Enter" && onSend) return handled(), send(true);
    if (mod && e.key === "]" && sel) return handled(), reorderSel("front");
    if (mod && e.key === "[" && sel) return handled(), reorderSel("back");
    if (!onButton && e.key === "Tab" && !mod && !e.altKey && e.target instanceof Node && stage.current?.contains(e.target)) {
      if (cycle(e.shiftKey ? -1 : 1)) handled();
      return;
    }
    if (!onButton && sel && e.altKey && !mod && e.key.startsWith("Arrow")) {
      const step = Math.max(1, Math.round((e.shiftKey ? 10 : 1) / view));
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      return handled(), resizeByKey(dx, dy);
    }
    if (mod || e.altKey) return;
    if ((e.key === "Delete" || e.key === "Backspace") && sel) return handled(), deleteSel();
    if (e.key === "Escape") {
      if (drag.current) return handled(), cancelDrag();
      if (leaving) return handled(), setLeaving(false);
      if (selId) return handled(), setSelId(null);
      return handled(), back();
    }
    if (!onButton && e.key === "Enter" && sel?.kind === "text") return handled(), startEdit(sel);
    if (!onButton && sel && e.key.startsWith("Arrow")) {
      const step = Math.max(1, Math.round((e.shiftKey ? 10 : 1) / view));
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      return handled(), nudge(dx, dy);
    }
    if (e.key.length === 1) {
      const hit = TOOLS.find((x) => x.key === k);
      if (hit) return handled(), pickTool(hit.id);
    }
  };

  // ---- Out ----
  const finish = (then: (png: string) => void) => {
    if (!img || busy) return;
    commitText();
    setBusy(true);
    setError(null);
    // A frame first, so the "Preparing…" label shows before a large image is encoded.
    setTimeout(() => {
      try {
        const png = exportPng(img, docRef.current);
        rememberOrigin(png, { src: drawnOn, doc: docRef.current });
        done();
        then(png);
      } catch {
        setError(t("imageEditor.error.make"));
      } finally {
        setBusy(false);
      }
    }, 0);
  };
  const send = (submit = false) => onSend && finish((png) => onSend(message.trim(), png, submit));
  /** Copy and Save keep the editor open: the PNG is made without finishing the draft. */
  const [note, setNote] = useState<string | null>(null);
  const keep = async (what: "copy" | "save") => {
    if (!img || busy) return;
    commitText();
    setError(null);
    try {
      const png = exportPng(img, docRef.current);
      rememberOrigin(png, { src: drawnOn, doc: docRef.current });
      if (what === "copy") {
        await copyEditedImage(png);
        setNote(t("imageEditor.note.copied"));
      } else {
        const path = await exportEditedImage(png, name);
        setNote(t("imageEditor.note.saved", { path: path.split(/[\\/]/).slice(-2).join("/") }));
      }
    } catch (err) {
      setError(what === "copy" ? t("imageEditor.error.copy") : t("imageEditor.error.save", { message: String((err as Error)?.message ?? err) }));
    }
  };
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 2500);
    return () => clearTimeout(t);
  }, [note]);
  const apply = () => onApply && finish((png) => onApply(png));
  const dirty = canUndo(hist);
  const back = () => {
    commitText();
    if (dirty && !leaving) return setLeaving(true);
    done();
    onBack();
  };
  const discard = () => {
    done();
    onBack();
  };

  const toolLabel = t(`imageEditor.tool.${tool}`);
  const pct = Math.round(view * 100);
  const hs = 9 / view;
  const showSel = sel && !(typing && typing.id === sel.id);
  const stepNo = sel?.kind === "counter" ? counterNumbers(doc.marks).get(sel.id) : undefined;
  const selName = sel ? (stepNo ? t("imageEditor.step", { n: stepNo }) : t(`imageEditor.kind.${sel.kind}`)) : "";
  const cropHandles = tool === "crop" && doc.crop ? BOX_HANDLES.map((h) => ({ h, at: handlePoint(doc.crop!, h) })) : [];
  // Measured with the canvas font the mark is painted in, so capitals, wide glyphs and CJK are never cut off.
  const typingWidth = typing ? Math.ceil(Math.max(measure(t("imageEditor.text.placeholder"), typing.size), ...typing.text.split("\n").map((l) => measure(l, typing.size))) * view + typing.size * view * 0.6 + 4) : 0;
  const handlesLive = !!sel && (tool === "select" || selBy === "pick");

  // ---- Bars (design draft 2026-11-30: they move, dock top / left / right, turn vertical) ----
  const area = useRef<HTMLDivElement>(null);
  const toolsBox = useRef<HTMLDivElement>(null);
  const optionsBox = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useBarsPlace(showcase?.bars);
  const [dragging, setDragging] = useState<{ which: "tools" | "options"; at: Pt; target: Dock | null } | null>(null);
  const vertical = isVertical(place.tools);
  /** An ARIA token, not language. */
  const orientation = vertical ? "vertical" : "horizontal";
  const dock = place.tools.dock;
  const inset = useInset(toolsBox, dock, [vertical, place.options.attached, tool, sel?.kind, !!doc.crop]);
  const [colorsOpen, setColorsOpen] = useState(false);
  useEffect(() => setColorsOpen(false), [selId]);

  const toolHint =
    tool === "select"
      ? t("imageEditor.hint.select")
      : tool === "arrow"
        ? arrowStyle === "curved"
          ? t("imageEditor.hint.curved")
          : t("imageEditor.hint.snap45")
        : tool === "highlight"
          ? t("imageEditor.hint.highlight")
          : tool === "pixelate" || tool === "blur" || tool === "spotlight"
            ? t("imageEditor.hint.hide")
            : tool === "text" || tool === "counter"
              ? t("imageEditor.hint.place")
              : tool === "crop"
                ? t("imageEditor.hint.crop")
                : "";
  const withColour = tool !== "select" && tool !== "pixelate" && tool !== "blur" && tool !== "spotlight" && tool !== "crop";
  const withSize = withColour && tool !== "highlight";
  const optionsVertical = place.options.attached ? vertical : false;

  const colourGroup = (
    <div role="radiogroup" aria-label={forHighlight ? t("imageEditor.colour.highlight") : t("imageEditor.colour")} className={cn("grid shrink-0 gap-1.5 p-1", optionsVertical ? "grid-cols-4" : "grid-flow-col")}>
      {COLORS.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={shownColor === c} aria-label={colorName(c)} title={colorName(c)} onClick={() => pickColor(c)} className={cn("size-4 rounded-full border", shownColor === c ? "border-ac-text ring-2 ring-ac-brand-line" : "border-ac-line2")} style={{ background: c }} />
      ))}
    </div>
  );
  const sizeGroup = (
    <div role="radiogroup" aria-label={t("imageEditor.size")} className="flex shrink-0 gap-0.5">
      {SIZES.map((sz) => (
        <button key={sz} type="button" role="radio" aria-checked={size === sz} aria-label={t(SIZE_KEY[sz])} title={t(SIZE_KEY[sz])} onClick={() => pickSize(sz)} className={cn("inline-flex h-6 w-7 items-center justify-center rounded-md", size === sz ? "bg-ac-panel" : "hover:bg-ac-panel")}>
          <span className="rounded-full bg-ac-soft" style={{ width: 14, height: { s: 2, m: 4, l: 7 }[sz] }} />
        </button>
      ))}
    </div>
  );
  const cropGroup = doc.crop ? (
    <>
      <span className="px-1 text-ac-soft">
        {t("imageEditor.crop.size", { w: Math.round(doc.crop.w), h: Math.round(doc.crop.h) })}
      </span>
      <Button size="sm" variant="ghost" onClick={() => change((d) => ({ ...d, crop: null }))}>
        {t("imageEditor.crop.remove")}
      </Button>
    </>
  ) : null;
  const optionsBody = (
    <>
      {place.options.attached ? null : (
        <Grip
          label={t("imageEditor.options.move")}
          area={area}
          bar={optionsBox}
          onDrag={(at) => setDragging(at ? { which: "options", at, target: null } : null)}
          onDrop={(at) => setPlace((p) => ({ ...p, options: { attached: false, x: at.x, y: at.y } }))}
          onReset={() => setPlace((p) => ({ ...p, options: { attached: true } }))}
        />
      )}
      {withColour && colourGroup}
      {withSize && (
        <>
          <Sep vertical={optionsVertical} />
          {sizeGroup}
        </>
      )}
      {tool === "arrow" && (
        <>
          <Sep vertical={optionsVertical} />
          <ArrowStylePicker value={arrowStyle} onPick={pickArrow} />
        </>
      )}
      {tool === "crop" && cropGroup}
      {toolHint && !(tool === "crop" && doc.crop) && <span className={cn("px-1.5 text-[11.5px] text-ac-muted", optionsVertical ? "w-[132px] whitespace-normal" : "whitespace-nowrap")}>{toolHint}</span>}
      {place.options.attached && (
        <button type="button" aria-label={t("imageEditor.options.detach")} title={t("imageEditor.options.detachTip")} onPointerDown={(e) => {
          // A drag from here takes the options off the tool bar, to where it is dropped.
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          const a = area.current?.getBoundingClientRect();
          const b = optionsBox.current?.getBoundingClientRect();
          if (!a || !b) return;
          const off = { x: e.clientX - b.left, y: e.clientY - b.top };
          const at = (ev: PointerEvent) => ({ x: Math.max(0, Math.min(ev.clientX - a.left - off.x, a.width - b.width)), y: Math.max(0, Math.min(ev.clientY - a.top - off.y, a.height - b.height)) });
          const move = (ev: PointerEvent) => setDragging({ which: "options", at: at(ev), target: null });
          const upH = (ev: PointerEvent) => {
            window.removeEventListener("pointermove", move);
            window.removeEventListener("pointerup", upH);
            setDragging(null);
            const to = at(ev);
            if (Math.hypot(to.x - (b.left - a.left), to.y - (b.top - a.top)) > 8) setPlace((p) => ({ ...p, options: { attached: false, x: to.x, y: to.y } }));
          };
          window.addEventListener("pointermove", move);
          window.addEventListener("pointerup", upH);
        }} className="inline-flex size-5 shrink-0 cursor-grab items-center justify-center rounded text-ac-faint hover:text-ac-soft">
          <svg viewBox="0 0 10 10" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
            <path d="M1 4h8M1 7h8" />
          </svg>
        </button>
      )}
    </>
  );
  const optionsShown = withColour || !!toolHint || (tool === "crop" && !!doc.crop);

  const toolsBar = (
    <Panel vertical={vertical} role="toolbar" aria-label={t("imageEditor.tools")} aria-orientation={orientation}>
      <Grip
        label={t("imageEditor.tools.move")}
        vertical={vertical}
        area={area}
        bar={toolsBox}
        onDrag={(at, ptr) => setDragging(at && ptr ? { which: "tools", at, target: dropTarget(ptr, area.current?.clientWidth ?? 0) } : null)}
        onDrop={(at, ptr, w) => {
          const to = dropTarget(ptr, w);
          setPlace((p) => ({ ...p, tools: to ? { dock: to } : { dock: "free", x: at.x, y: at.y, vertical } }));
        }}
        onReset={() => setPlace((p) => ({ ...p, tools: { dock: "top" } }))}
      />
      {TOOL_GROUPS.map((g, gi) => (
        <span key={gi} className={cn("flex items-center gap-0.5", vertical ? "flex-col" : "flex-row")}>
          {gi > 0 && <Sep vertical={vertical} />}
          {g.map((id) => {
            const tl = TOOLS.find((x) => x.id === id)!;
            return (
              <button
                key={tl.id}
                type="button"
                aria-label={t(`imageEditor.tool.${tl.id}`)}
                aria-pressed={tool === tl.id}
                aria-keyshortcuts={tl.key.toUpperCase()}
                title={`${t(`imageEditor.tool.${tl.id}`)}  ${tl.key.toUpperCase()}`}
                onClick={() => pickTool(tl.id)}
                className={cn("inline-flex h-[30px] w-8 shrink-0 items-center justify-center rounded-md [&_svg]:size-4", tool === tl.id ? "bg-ac-brand-tint text-ac-brand-text ring-1 ring-inset ring-ac-brand-line" : "text-ac-soft hover:bg-ac-panel hover:text-ac-text")}
              >
                {tl.icon}
              </button>
            );
          })}
        </span>
      ))}
      <Sep vertical={vertical} />
      <button type="button" aria-label={vertical ? t("imageEditor.tools.horizontal") : t("imageEditor.tools.vertical")} title={t("imageEditor.tools.turn")} onClick={() => setPlace((p) => ({ ...p, tools: turned(p.tools) }))} className="inline-flex h-[30px] w-[26px] shrink-0 items-center justify-center rounded-md text-ac-faint hover:bg-ac-panel hover:text-ac-soft">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
          <rect x="3" y="9" width="12" height="6" rx="1.5" />
          <path d="M18 4v10M15.5 11.5 18 14l2.5-2.5" />
        </svg>
      </button>
    </Panel>
  );
  const optionsPanel = optionsShown && (
    <Panel vertical={optionsVertical} className={cn("rounded-[10px] bg-ac-panel px-1.5 py-1", optionsVertical && "items-start")} aria-label={t("imageEditor.options")}>
      {optionsBody}
    </Panel>
  );
  const freeAt = place.tools.dock === "free" ? { left: place.tools.x, top: place.tools.y } : null;
  const groupStyle: React.CSSProperties =
    dragging?.which === "tools"
      ? { left: dragging.at.x, top: dragging.at.y }
      : dock === "top"
        ? { top: 10, left: "50%", transform: "translateX(-50%)" }
        : dock === "left"
          ? { left: 10, top: "50%", transform: "translateY(-50%)" }
          : dock === "right"
            ? { right: 10, top: "50%", transform: "translateY(-50%)" }
            : { ...freeAt };
  const groupFlex = !place.options.attached ? "" : vertical ? (dock === "right" ? "flex-row-reverse items-start" : "flex-row items-start") : "flex-col items-center";
  const optionsFreeStyle: React.CSSProperties | null = place.options.attached ? null : dragging?.which === "options" ? { left: dragging.at.x, top: dragging.at.y } : { left: place.options.x, top: place.options.y };

  // The selected mark's own bar, next to it (as in CleanShot): colour, style, order, duplicate, delete.
  const selBounds = showSel && sel && !live ? boundsOf(sel, measure) : null;
  const selBarAbove = selBounds ? selBounds.y * view > 52 : true;
  const selColour = sel && "color" in sel ? (sel as { color: string }).color : null;
  const selectionBar = selBounds && sel && (
    <div
      onPointerDown={stopDown}
      className="absolute z-10 -translate-x-1/2"
      style={{ left: (selBounds.x + selBounds.w / 2) * view, top: selBarAbove ? selBounds.y * view - 46 : (selBounds.y + selBounds.h) * view + 12 }}
    >
      <Panel aria-label={t("imageEditor.selOptions", { name: selName })} className="rounded-[10px] p-0.5">
        {selColour && (
          <>
            <button type="button" aria-label={t("imageEditor.sel.colour")} aria-expanded={colorsOpen} title={t("imageEditor.colour")} onClick={() => setColorsOpen((o) => !o)} className="mx-1 inline-flex size-6 items-center justify-center rounded-md hover:bg-ac-panel">
              <span className="size-4 rounded-full border border-ac-text ring-2 ring-ac-brand-line" style={{ background: selColour }} />
            </button>
            {colorsOpen && (
              <div role="radiogroup" aria-label={t("imageEditor.sel.colourGroup")} className="flex gap-1 px-1">
                {COLORS.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={selColour === c} aria-label={colorName(c)} title={colorName(c)} onClick={() => (restyleSel({ color: c }), setColorsOpen(false))} className="size-4 rounded-full border border-ac-line2" style={{ background: c }} />
                ))}
              </div>
            )}
            <Sep />
          </>
        )}
        {sel.kind === "arrow" && (
          <>
            <ArrowStylePicker value={(sel as { style?: ArrowStyle }).style ?? "straight"} onPick={pickArrow} label={t("imageEditor.sel.arrowStyle")} />
            <Sep />
          </>
        )}
        {sel.kind === "counter" && (
          <>
            <IconButton label={t("imageEditor.step.earlier")} className="size-7" onClick={() => shiftSel(-1)}>
              <ArrowUp01 />
            </IconButton>
            <IconButton label={t("imageEditor.step.later")} className="size-7" onClick={() => shiftSel(1)}>
              <ArrowDown01 />
            </IconButton>
            <Sep />
          </>
        )}
        {sel.kind === "text" && (
          <>
            <IconButton label={t("imageEditor.editText")} className="size-7" onClick={() => startEdit(sel)}>
              <Type />
            </IconButton>
            <Sep />
          </>
        )}
        <IconButton label={t("imageEditor.duplicate")} className="size-7" onClick={duplicateSel}>
          <Copy />
        </IconButton>
        <IconButton label={t("imageEditor.front")} className="size-7" onClick={() => reorderSel("front")}>
          <BringToFront />
        </IconButton>
        <IconButton label={t("imageEditor.delete")} className="size-7 text-ac-alert-text hover:text-ac-alert-text" onClick={deleteSel}>
          <Trash2 />
        </IconButton>
      </Panel>
    </div>
  );

  const toTerminal = target === "terminal";
  return (
    <section aria-label={t("imageEditor.editImage", { name })} data-image-editor="" className="flex min-h-0 flex-1 flex-col" onKeyDown={onKey}>
      <SubviewBar parentTitle={parentTitle} onBack={back} icon={<ImageIcon className="size-3.5 shrink-0 text-ac-muted" aria-hidden />} label={name}>
        {img && (
          <span className="ml-2 shrink-0 font-ac-mono text-[11px] text-ac-faint">
            {W} × {H} · {tp("imageEditor.marks", doc.marks.length)}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {leaving ? (
            <span role="alert" className="flex items-center gap-2 text-[12px] text-ac-soft">
              {t("clips.editor.leaveQuestion")}
              <Button size="sm" variant="danger" onClick={discard}>
                {t("clips.editor.discard")}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setLeaving(false)} autoFocus>
                {t("clips.editor.keepEditing")}
              </Button>
            </span>
          ) : (
            <>
              <IconButton label={t("imageEditor.undo")} disabled={!canUndo(hist)} onClick={doUndo}>
                <Undo2 />
              </IconButton>
              <IconButton label={t("imageEditor.redo")} disabled={!canRedo(hist)} onClick={doRedo}>
                <Redo2 />
              </IconButton>
              <span className="mx-1 h-4 w-px bg-ac-line" />
              <span className="flex items-center rounded-md border border-ac-line">
                <IconButton label={t("imageEditor.zoomOut")} className="size-7" disabled={!img} onClick={() => zoomTo(zoomStep(view, -1))}>
                  <ZoomOut />
                </IconButton>
                <button type="button" disabled={!img} aria-label={t("imageEditor.zoomFit", { pct })} title={t("imageEditor.fit")} onClick={() => setZoom("fit")} className={cn("h-7 min-w-[48px] px-1 font-ac-mono text-[11.5px] hover:bg-ac-raise", zoom === "fit" ? "text-ac-muted" : "text-ac-text")}>
                  {pct}%
                </button>
                <IconButton label={t("imageEditor.zoomIn")} className="size-7" disabled={!img} onClick={() => zoomTo(zoomStep(view, 1))}>
                  <ZoomIn />
                </IconButton>
              </span>
              <IconButton label={t("imageEditor.fit")} disabled={!img} onClick={() => setZoom("fit")}>
                <Maximize />
              </IconButton>
            </>
          )}
        </span>
      </SubviewBar>
      <div ref={area} className="relative flex min-h-0 flex-1 flex-col">
        <div ref={stage} tabIndex={0} aria-label={t("imageEditor.canvas")} className="relative min-h-0 flex-1 overflow-auto bg-ac-bg bg-[radial-gradient(var(--ac-line)_1px,transparent_1px)] [background-size:16px_16px] outline-none">
          <div className="flex min-h-full w-max min-w-full items-center justify-center p-4" style={{ paddingTop: Math.max(16, inset.top + 12), paddingLeft: Math.max(16, inset.left + 12), paddingRight: Math.max(16, inset.right + 12) }}>
            {failed ? (
              <p role="alert" className="text-[13px] text-ac-alert-text">
                {t("imageEditor.failed")}
              </p>
            ) : !img ? (
              <p className="text-[13px] text-ac-muted">{t("imageEditor.loading")}</p>
            ) : (
              <div className="relative shrink-0" style={{ width: cssW, height: cssH, cursor, touchAction: "none" }} onPointerDown={down} onPointerMove={moveH} onPointerUp={up} onPointerCancel={cancelDrag} onDoubleClick={(e) => {
                const t = hitTest(doc.marks, toImage(e), tol, measure);
                if (t?.kind === "text") startEdit(t);
              }}>
                <canvas ref={canvas} data-editor-canvas="" role="img" aria-label={t("imageEditor.canvasTool", { name, tool: toolLabel })} className="block size-full rounded-md shadow-[0_12px_36px_rgba(0,0,0,0.45)]" />
                {(showSel || cropHandles.length > 0) && (
                  <svg data-selection="" aria-hidden className="pointer-events-none absolute inset-0 overflow-visible" width={cssW} height={cssH} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
                    {showSel && sel && (sel.kind === "arrow" || sel.kind === "line" ? <path d={pathOf(sel).map((q, i) => `${i ? "L" : "M"}${q.x} ${q.y}`).join(" ")} fill="none" vectorEffect="non-scaling-stroke" strokeWidth={1} strokeDasharray="4 3" style={{ stroke: "var(--ac-brand)" }} /> : <SelBox r={boundsOf(sel, measure)} pad={4 / view} />)}
                    {showSel && sel && handlesLive && handlesOf(sel, measure).map(({ h, at }) => <HandleDot key={h} id={h} at={at} size={hs} round={reshapeOf(sel.kind) === "ends"} />)}
                    {cropHandles.map(({ h, at }) => (
                      <HandleDot key={`crop:${h}`} id={`crop:${h}`} at={at} size={hs} cursorOf={h} />
                    ))}
                  </svg>
                )}
                {selectionBar}
                {typing && (
                  <textarea
                    ref={textBox}
                    aria-label={t("imageEditor.text.onImage")}
                    value={typing.text}
                    rows={typing.text.split("\n").length}
                    spellCheck={false}
                    placeholder={t("imageEditor.text.placeholder")}
                    onChange={(e) => typingRef.current && setTyping({ ...typingRef.current, text: e.target.value })}
                    onBlur={onTextBlur}
                    onPointerDown={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.nativeEvent.isComposing) return;
                      // Enter keeps the text (⇧↵ for a new line); Esc keeps it too — nothing typed is thrown away.
                      if ((e.key === "Enter" && !e.shiftKey) || e.key === "Escape") {
                        e.preventDefault();
                        commitText(true);
                      }
                    }}
                    className="absolute resize-none overflow-hidden whitespace-pre border-0 bg-transparent p-0 font-semibold outline-dashed outline-1 outline-offset-4 outline-ac-brand-line placeholder:text-ac-faint"
                    style={{
                      left: typing.at.x * view,
                      top: typing.at.y * view,
                      width: typingWidth,
                      color: typing.color,
                      caretColor: typing.color,
                      fontSize: typing.size * view,
                      fontFamily: FONT_FAMILY,
                      lineHeight: LINE_HEIGHT,
                      textShadow: `0 0 2px ${outlineFor(typing.color)}, 0 0 1px ${outlineFor(typing.color)}`,
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
        {dragging?.which === "tools" && <DockZones target={dragging.target} />}
        <div ref={toolsBox} data-bars="" data-dock={dragging?.which === "tools" ? "drag" : dock} onPointerDown={stopDown} className={cn("pointer-events-none absolute z-30 flex gap-1.5", groupFlex)} style={groupStyle}>
          {toolsBar}
          {place.options.attached && <div ref={optionsBox}>{optionsPanel}</div>}
        </div>
        {!place.options.attached && optionsPanel && (
          <div ref={optionsBox} onPointerDown={stopDown} className="absolute z-30" style={optionsFreeStyle ?? undefined}>
            {optionsPanel}
          </div>
        )}
      </div>
      <p role="status" className="sr-only">
        {sel ? t("imageEditor.selected", { name: selName, i: doc.marks.findIndex((m) => m.id === sel.id) + 1, n: doc.marks.length }) : ""}
      </p>
      <div className="flex shrink-0 items-end gap-2.5 border-t border-ac-line bg-ac-panel px-3 py-2.5">
        {onSend ? (
          <textarea
            aria-label={toTerminal ? t("imageEditor.msg.terminalLabel") : t("imageEditor.msg.label")}
            value={message}
            rows={2}
            placeholder={toTerminal ? t("imageEditor.msg.terminalPlaceholder") : t("imageEditor.msg.placeholder")}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(e.metaKey || e.ctrlKey);
              }
            }}
            className="min-h-[52px] flex-1 resize-none rounded-[10px] border border-ac-line2 bg-ac-bg px-2.5 py-1.5 text-[13px] text-ac-text outline-none placeholder:text-ac-faint focus:border-ac-brand-line"
          />
        ) : (
          <span className="flex-1 self-center text-[11.5px] text-ac-muted">{dirty ? t("imageEditor.hint.original") : t("imageEditor.hint.draw")}</span>
        )}
        <div className="flex shrink-0 flex-col items-end gap-1.5">
          {error ? (
            <p role="alert" className="text-[11.5px] text-ac-alert-text">
              {error}
            </p>
          ) : note ? (
            <p role="status" className="flex items-center gap-1 text-[11.5px] text-ac-ok-text">
              <Check className="size-3.5" aria-hidden /> {note}
            </p>
          ) : (
            <p className="text-[11.5px] text-ac-faint">{toTerminal ? t("imageEditor.foot.terminal") : t("imageEditor.foot.session")}</p>
          )}
          <div className="flex gap-1.5">
            {toTerminal ? (
              <>
                {onApply && (
                  <Button variant="secondary" disabled={!img || busy} onClick={apply}>
                    {t("imageEditor.pastePath")}
                  </Button>
                )}
                {onSend && (
                  <Button variant="primary" aria-label={t("imageEditor.typeInto")} title={t("imageEditor.typeIntoTip")} disabled={!img || busy} onClick={() => send(false)}>
                    <SquareTerminal /> {busy ? t("imageEditor.preparing") : t("imageEditor.typeInto")} <Kbd>⌘↵</Kbd>
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button variant="secondary" disabled={!img || busy} onClick={() => void keep("copy")}>
                  <ClipboardCopy /> {t("imageEditor.copy")}
                </Button>
                <Button variant="secondary" disabled={!img || busy} onClick={() => void keep("save")}>
                  <Download /> {t("imageEditor.save")}
                </Button>
                {onApply && (
                  <Button variant="secondary" disabled={!img || busy} onClick={apply}>
                    {t("imageEditor.use")}
                  </Button>
                )}
                {onSend && (
                  <Button variant="primary" aria-label={t("imageEditor.sendLabel")} disabled={!img || busy} onClick={() => send(false)}>
                    <Send /> {busy ? t("imageEditor.preparing") : t("imageEditor.sendSession")} <Kbd>⌘↵</Kbd>
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function SelBox({ r, pad }: { r: Rect; pad: number }) {
  return <rect x={r.x - pad} y={r.y - pad} width={r.w + 2 * pad} height={r.h + 2 * pad} fill="none" vectorEffect="non-scaling-stroke" strokeWidth={1} strokeDasharray="4 3" style={{ stroke: "var(--ac-brand)" }} />;
}

function HandleDot({ id, at, size, round, cursorOf }: { id: string; at: Pt; size: number; round?: boolean; cursorOf?: Handle }) {
  const h = (cursorOf ?? id) as Handle;
  const common = { "data-handle": id, "aria-label": t("imageEditor.resize", { where: HANDLE_KEY[h] ? t(HANDLE_KEY[h]) : "" }), className: "pointer-events-auto", vectorEffect: "non-scaling-stroke" as const, strokeWidth: 1.5, fill: "#ffffff", style: { stroke: "var(--ac-brand)", cursor: CURSOR[h] ?? "move" } };
  return round ? <circle cx={at.x} cy={at.y} r={size / 2} {...common} /> : <rect x={at.x - size / 2} y={at.y - size / 2} width={size} height={size} rx={size / 5} {...common} />;
}
