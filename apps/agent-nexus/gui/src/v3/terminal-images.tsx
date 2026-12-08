/** The images of a hosted terminal session (owner, 2026-11-30): what was dropped on the terminal, and what the
 *  image editor saved from it, as thumbnails above the terminal. A terminal shows no image itself; this strip is
 *  where one is looked at again and opened in the editor. Kept per session while the app runs. */
import { cn } from "../lib/utils.js";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Image as ImageIcon, X } from "lucide-react";
import { t, tp } from "../i18n/index.js";

export interface TerminalImage {
  /** The file's absolute path: what the terminal was given. */
  path: string;
  name: string;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;
/** Whether a dropped path is one of the images the agents read. Pure. */
export const isImagePath = (p: string) => IMAGE_EXT.test(p);
const nameOf = (p: string) => p.split(/[\\/]/).pop() || p;

const KEPT = 12;
const bySession = new Map<string, TerminalImage[]>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** Adds images to a session's strip, newest last, each path once; only images are taken. */
export function addTerminalImages(session: string, paths: readonly string[]) {
  // Each path once, where it last came: a drop that names one twice still adds it once.
  const add = paths.filter((p, i) => isImagePath(p) && paths.lastIndexOf(p) === i);
  if (!add.length) return;
  const cur = (bySession.get(session) ?? []).filter((i) => !add.includes(i.path));
  bySession.set(session, [...cur, ...add.map((path) => ({ path, name: nameOf(path) }))].slice(-KEPT));
  changed();
}

export function removeTerminalImage(session: string, path: string) {
  const cur = bySession.get(session);
  if (!cur) return;
  bySession.set(session, cur.filter((i) => i.path !== path));
  changed();
}

/** For tests and the design canvas. */
export const forgetTerminalImages = () => (bySession.clear(), changed());

const NONE: TerminalImage[] = [];
export function useTerminalImages(session: string): TerminalImage[] {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => bySession.get(session) ?? NONE,
  );
}

/** One thumbnail: read once from its path (a data URL), a plain icon until then or when it cannot be read. */
function Thumb({ image, read, onOpen, onRemove, open }: { image: TerminalImage; read: (path: string) => Promise<string>; onOpen: (src: string) => void; onRemove: () => void; open?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    read(image.path).then(
      (s) => alive && setSrc(s),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, [image.path, read]);
  return (
    <span className="group/thumb relative inline-flex shrink-0">
      <button
        type="button"
        disabled={!src}
        aria-label={t("transcript.images.open", { name: image.name })}
        aria-current={open || undefined}
        title={failed ? t("transcript.images.failed", { name: image.name }) : t("transcript.images.openTip", { name: image.name })}
        onClick={() => src && onOpen(src)}
        className={cn("inline-flex h-10 max-w-[180px] items-center gap-2 rounded-md border pl-1 pr-2 text-[11.5px] hover:border-ac-brand-line hover:text-ac-text disabled:opacity-60", open ? "border-ac-brand-line bg-ac-brand-tint text-ac-text" : "border-ac-line2 bg-ac-raise text-ac-soft")}
      >
        {src ? <img src={src} alt="" className="h-8 w-10 rounded object-cover" /> : <ImageIcon className="mx-2 size-4 text-ac-faint" />}
        <span className="truncate">{image.name}</span>
      </button>
      <button type="button" aria-label={t("transcript.images.remove", { name: image.name })} onClick={onRemove} className="absolute -right-1.5 -top-1.5 hidden size-4 items-center justify-center rounded-full border border-ac-line2 bg-ac-panel text-ac-faint hover:text-ac-text group-hover/thumb:inline-flex focus-visible:inline-flex [&_svg]:size-2.5">
        <X />
      </button>
    </span>
  );
}

/** The strip above the terminal: nothing while the session has no image. */
/** The strip above a hosted terminal (design draft, 2026-11-30): it stays while an image is open in the editor,
 *  so the next one is one click away, and marks the open one. */
export function TerminalImageStrip({ session, read, onOpen, openPath }: { session: string; read: (path: string) => Promise<string>; onOpen: (image: TerminalImage, src: string) => void; openPath?: string }) {
  const images = useTerminalImages(session);
  if (!images.length) return null;
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-ac-line bg-ac-panel px-3 py-1.5">
      <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-ac-muted">
        <ImageIcon className="size-3.5" aria-hidden /> {tp("transcript.images.count", images.length)}
      </span>
      <div role="list" aria-label={t("transcript.images.list")} className="flex min-w-0 items-center gap-2 overflow-x-auto py-1">
        {images.map((i) => (
          <span role="listitem" key={i.path}>
            <Thumb image={i} read={read} open={i.path === openPath} onOpen={(src) => onOpen(i, src)} onRemove={() => removeTerminalImage(session, i.path)} />
          </span>
        ))}
      </div>
      <span className="ml-auto hidden shrink-0 text-[11.5px] text-ac-faint lg:inline">{t("transcript.images.hint")}</span>
    </div>
  );
}
