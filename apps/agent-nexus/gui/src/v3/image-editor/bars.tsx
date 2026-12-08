/** The image editor's floating bars (design draft "bars move, dock left or right, turn vertical", 2026-11-30):
 *  the tool bar docks at the top (horizontal), at the left or right edge (vertical) or stays where it was
 *  dropped; its options row hangs on it and turns with it, or is dragged off on its own. Where they are is
 *  remembered on this device for the next image. */
import { useLayoutEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { cn } from "./cn.js";
import { t } from "./host.js";

export type Dock = "top" | "left" | "right";
export type ToolsPlace = { dock: Dock } | { dock: "free"; x: number; y: number; vertical: boolean };
export type OptionsPlace = { attached: true } | { attached: false; x: number; y: number };
export interface BarsPlace {
  tools: ToolsPlace;
  options: OptionsPlace;
}

export const DEFAULT_PLACE: BarsPlace = { tools: { dock: "top" }, options: { attached: true } };
const KEY = "agent-switch.image-editor.bars";
/** How close to an edge of the stage a dropped bar docks there, in CSS pixels. */
export const DOCK_ZONE = 56;

export function loadPlace(): BarsPlace {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "null") as BarsPlace | null;
    const t = v?.tools;
    const okTools = t && (t.dock === "top" || t.dock === "left" || t.dock === "right" || (t.dock === "free" && Number.isFinite(t.x) && Number.isFinite(t.y)));
    const o = v?.options;
    const okOptions = o && (o.attached === true || (o.attached === false && Number.isFinite(o.x) && Number.isFinite(o.y)));
    return okTools && okOptions ? v! : DEFAULT_PLACE;
  } catch {
    return DEFAULT_PLACE;
  }
}
function savePlace(p: BarsPlace) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage off: the bars still move, they just start at the top next time */
  }
}

/** Where a bar dropped with the pointer at `pointer` (in the stage's box, `w` wide) lands: a dock zone, or
 *  null for right there. Pure. */
export function dropTarget(pointer: { x: number; y: number }, w: number): Dock | null {
  if (pointer.x <= DOCK_ZONE) return "left";
  if (pointer.x >= w - DOCK_ZONE) return "right";
  if (pointer.y <= DOCK_ZONE * 0.8) return "top";
  return null;
}
export const isVertical = (t: ToolsPlace) => (t.dock === "free" ? t.vertical : t.dock !== "top");
/** The tool bar turned by hand: top → left, a side → top, a free bar flips in place. Pure. */
export const turned = (t: ToolsPlace): ToolsPlace => (t.dock === "free" ? { ...t, vertical: !t.vertical } : t.dock === "top" ? { dock: "left" } : { dock: "top" });

/** Where the bars are, remembered on this device; a `fixed` start (the design canvas) is used and not stored. */
export function useBarsPlace(fixed?: BarsPlace) {
  const [place, setPlace] = useState<BarsPlace>(() => fixed ?? loadPlace());
  const update = (fn: (p: BarsPlace) => BarsPlace) =>
    setPlace((p) => {
      const next = fn(p);
      if (!fixed) savePlace(next);
      return next;
    });
  return [place, update] as const;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** A grip that moves its bar: the bar follows the pointer inside `area`, and `onDrop` gets the pointer and the
 *  bar's top left there. Double-click resets. */
export function Grip({ label, area, bar, vertical, onDrag, onDrop, onReset }: { label: string; area: RefObject<HTMLElement | null>; bar: RefObject<HTMLElement | null>; vertical?: boolean; onDrag: (at: { x: number; y: number } | null, pointer: { x: number; y: number } | null) => void; onDrop: (at: { x: number; y: number }, pointer: { x: number; y: number }, w: number, h: number) => void; onReset: () => void }) {
  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    const a = area.current?.getBoundingClientRect();
    const b = bar.current?.getBoundingClientRect();
    if (!a || !b) return;
    e.preventDefault();
    e.stopPropagation();
    const off = { x: e.clientX - b.left, y: e.clientY - b.top };
    const at = (ev: { clientX: number; clientY: number }) => ({ x: clamp(ev.clientX - a.left - off.x, 0, a.width - b.width), y: clamp(ev.clientY - a.top - off.y, 0, a.height - b.height) });
    const ptr = (ev: { clientX: number; clientY: number }) => ({ x: ev.clientX - a.left, y: ev.clientY - a.top });
    const move = (ev: PointerEvent) => onDrag(at(ev), ptr(ev));
    const upH = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", upH);
      window.removeEventListener("pointercancel", cancel);
      onDrag(null, null);
      onDrop(at(ev), ptr(ev), a.width, a.height);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", upH);
      window.removeEventListener("pointercancel", cancel);
      onDrag(null, null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", upH);
    window.addEventListener("pointercancel", cancel);
  };
  return (
    <button type="button" aria-label={label} title={t("clips.editor.barResetHint", { label })} onPointerDown={down} onDoubleClick={onReset} className={cn("inline-flex shrink-0 cursor-grab items-center justify-center rounded text-ac-faint hover:text-ac-soft active:cursor-grabbing", vertical ? "h-3.5 w-8" : "h-8 w-3.5")}>
      <svg viewBox="0 0 8 14" width="8" height="14" fill="currentColor" aria-hidden className={vertical ? "rotate-90" : undefined}>
        <circle cx="2" cy="2" r="1.2" />
        <circle cx="6" cy="2" r="1.2" />
        <circle cx="2" cy="7" r="1.2" />
        <circle cx="6" cy="7" r="1.2" />
        <circle cx="2" cy="12" r="1.2" />
        <circle cx="6" cy="12" r="1.2" />
      </svg>
    </button>
  );
}

/** The dock zones, lit while a bar is dragged; the one it would land in is stronger. */
export function DockZones({ target }: { target: Dock | null }) {
  const zone = (d: Dock, cls: string, size: React.CSSProperties) => <div aria-hidden data-dock-zone={d} data-active={target === d || undefined} className={cn("pointer-events-none absolute z-20 border-dashed border-ac-info bg-ac-info-tint", cls, target === d ? "opacity-100" : "opacity-40")} style={size} />;
  return (
    <>
      {zone("top", "inset-x-0 top-0 border-b", { height: DOCK_ZONE * 0.8 })}
      {zone("left", "inset-y-0 left-0 border-r", { width: DOCK_ZONE })}
      {zone("right", "inset-y-0 right-0 border-l", { width: DOCK_ZONE })}
    </>
  );
}

/** Measures the box the docked bars take from the stage's edge, so the image keeps clear of them. */
export function useInset(el: RefObject<HTMLElement | null>, dock: Dock | "free", deps: unknown[]) {
  const [inset, setInset] = useState({ top: 0, left: 0, right: 0 });
  useLayoutEffect(() => {
    const n = el.current;
    const measure = () => {
      const r = n?.getBoundingClientRect();
      const p = n?.offsetParent?.getBoundingClientRect();
      if (!r || !p || dock === "free") return setInset({ top: 0, left: 0, right: 0 });
      setInset({ top: dock === "top" ? r.bottom - p.top : 0, left: dock === "left" ? r.right - p.left : 0, right: dock === "right" ? p.right - r.left : 0 });
    };
    measure();
    if (!n || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(n);
    return () => ro.disconnect();
  }, [dock, ...deps]);
  return inset;
}

/** A small floating panel in the bars' look. */
export function Panel({ children, vertical, className, ...rest }: { children: ReactNode; vertical?: boolean; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn("pointer-events-auto flex items-center gap-0.5 rounded-[10px] border border-ac-line2 bg-ac-raise p-1 shadow-[0_8px_24px_rgba(0,0,0,0.35)]", vertical ? "flex-col" : "flex-row", className)}>
      {children}
    </div>
  );
}

export const Sep = ({ vertical }: { vertical?: boolean }) => <span aria-hidden className={cn("shrink-0 bg-ac-line2", vertical ? "my-1 h-px w-5" : "mx-1 h-5 w-px")} />;

/** Escape the pointer-down of a bar so the canvas under it does not start a mark. */
export const stopDown = (e: { stopPropagation: () => void }) => e.stopPropagation();
