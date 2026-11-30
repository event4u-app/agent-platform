/** Files dragged onto the window. The app webview's native drop (Tauri) carries real paths and fires for
 *  the whole window, so one listener serves every zone: the zone under the pointer lights up and takes the
 *  drop. The HTML5 drop is the fallback where there is no native one (a browser, tests); it carries Files. */
import { useEffect, useRef, useState, type RefObject } from "react";
import { FilePlus2 } from "lucide-react";

export interface Dropped {
  /** Absolute paths (the native drop). */
  paths: string[];
  /** File objects (the HTML5 drop). */
  files: File[];
}

interface Zone {
  el: () => HTMLElement | null;
  over: (on: boolean) => void;
  drop: (d: Dropped) => void;
}

const zones = new Set<Zone>();
let native: Promise<boolean> | null = null;
let hovered: Zone | null = null;
/** The native drop is listening: the HTML5 one then stays out, so a drop is never taken twice. */
let nativeOn = false;

/** The registered zone that holds this point; the innermost when zones nest. */
function zoneAt(x: number, y: number): Zone | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  let best: Zone | null = null;
  for (const z of zones) {
    const el = z.el();
    if (el?.contains(hit) && (!best || best.el()?.contains(el))) best = z;
  }
  return best;
}

function hover(z: Zone | null) {
  if (z === hovered) return;
  hovered?.over(false);
  hovered = z;
  z?.over(true);
}

/** A native drop's point in the page's CSS pixels. Tauri calls it physical, but on macOS wry hands over
 *  AppKit points (`draggingLocation`, unscaled) — already CSS pixels; elsewhere it is physical. Pure. */
export function dropPoint(p: { x: number; y: number }, mac: boolean, ratio: number): { x: number; y: number } {
  const r = mac ? 1 : ratio || 1;
  return { x: p.x / r, y: p.y / r };
}

const onMac = () => /Macintosh|Mac OS X/i.test(navigator.userAgent);

/** Subscribes once to the webview's drop events; false where there is no Tauri webview. */
function listenNative(): Promise<boolean> {
  native ??= import("@tauri-apps/api/webview")
    .then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(({ payload: p }) => {
        if (p.type === "leave") return hover(null);
        const pt = dropPoint(p.position, onMac(), window.devicePixelRatio);
        const z = zoneAt(pt.x, pt.y);
        if (p.type === "drop") {
          hover(null);
          if (z && p.paths.length) z.drop({ paths: p.paths, files: [] });
        } else hover(z);
      }),
    )
    .then(
      () => (nativeOn = true),
      () => false,
    );
  return native;
}

/** Makes `ref`'s element a drop zone; true while files are held over it. */
export function useFileDrop(ref: RefObject<HTMLElement | null>, onDrop: ((d: Dropped) => void) | null): boolean {
  const [over, setOver] = useState(false);
  const cb = useRef(onDrop);
  cb.current = onDrop;
  const enabled = !!onDrop;
  useEffect(() => {
    if (!enabled) return;
    const zone: Zone = { el: () => ref.current, over: setOver, drop: (d) => cb.current?.(d) };
    zones.add(zone);
    void listenNative();
    // The HTML5 fallback: only file drags, and only where the native drop did not take them.
    const el = ref.current;
    let depth = 0;
    const isFiles = (e: DragEvent) => !nativeOn && !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const overEv = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = (e: DragEvent) => {
      if (!isFiles(e)) return;
      if (--depth <= 0) (depth = 0), setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depth = 0;
      setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) cb.current?.({ paths: [], files });
    };
    el?.addEventListener("dragenter", enter);
    el?.addEventListener("dragover", overEv);
    el?.addEventListener("dragleave", leave);
    el?.addEventListener("drop", drop);
    return () => {
      zones.delete(zone);
      if (hovered === zone) hovered = null;
      setOver(false);
      el?.removeEventListener("dragenter", enter);
      el?.removeEventListener("dragover", overEv);
      el?.removeEventListener("dragleave", leave);
      el?.removeEventListener("drop", drop);
    };
  }, [ref, enabled]);
  return over;
}

/** The hover state over a whole zone: a dashed frame and what a drop does. Lets the pointer through. */
export function DropOverlay({ label }: { label: string }) {
  return (
    <div aria-hidden data-drop-overlay="" className="pointer-events-none absolute inset-1.5 z-20 flex items-center justify-center rounded-[10px] border-2 border-dashed border-ac-brand-line bg-ac-brand-tint">
      <span className="inline-flex items-center gap-2 rounded-md border border-ac-line2 bg-ac-panel px-3 py-1.5 text-[12.5px] text-ac-text" style={{ boxShadow: "var(--ac-shadow)" }}>
        <FilePlus2 className="size-4 text-ac-brand-text" /> {label}
      </span>
    </div>
  );
}

/** A path as a terminal drop types it: shell-special characters escaped with a backslash. Pure. */
export const shellPath = (p: string): string => p.replace(/([^A-Za-z0-9_\-.,:/@%+=~])/g, "\\$1");
