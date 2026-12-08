/** The image editor's marks kept beside an image clip (roadmap road-to-one-bar-for-launch-copy-drop-and-shot, step
 *  7.2; docs/contracts/clips.md § Marks): read with `clip marks get` and passed to the editor as `seed`, written with
 *  `clip marks set` from its `onMarks` once drawing pauses. The store guards every write; a refusal is said here. */
import { t, type TKey } from "../i18n/index.js";
import { clipMarks, saveClipMarks } from "../ipc.js";
import { ARROW_STYLES, type Doc, type Mark } from "./image-editor/annotate.js";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isPt = (v: unknown): boolean => isObj(v) && isNum(v.x) && isNum(v.y);
const isStr = (v: unknown): v is string => typeof v === "string";
const span = (m: Record<string, unknown>) => isPt(m.a) && isPt(m.b);

/** Whether `m` has every field annotate.ts reads when it draws, hit-tests or moves a mark of its kind. */
function isMark(m: unknown): m is Mark {
  if (!isObj(m) || !isStr(m.id)) return false;
  switch (m.kind) {
    case "arrow":
    case "rect":
    case "ellipse":
    case "line":
      return (
        span(m) &&
        isStr(m.color) &&
        isNum(m.width) &&
        (m.style === undefined || (ARROW_STYLES as readonly unknown[]).includes(m.style)) &&
        (m.bend === undefined || isNum(m.bend))
      );
    case "highlight":
      return span(m) && isStr(m.color);
    case "pixelate":
    case "blur":
    case "spotlight":
      return span(m);
    case "pen":
      return isStr(m.color) && isNum(m.width) && Array.isArray(m.points) && m.points.every(isPt);
    case "text":
      return isStr(m.color) && isNum(m.size) && isPt(m.at) && isStr(m.text);
    case "counter":
      return isStr(m.color) && isNum(m.size) && isPt(m.at) && isNum(m.order);
    default:
      return false;
  }
}

/**
 * A saved doc in the editor's shape, or null when it is not one at all. The store keeps any JSON object (another
 * writer may have put anything there); a mark the editor cannot draw is dropped, so a bad one never crashes the
 * editor and the good ones still come back.
 */
export function asDoc(raw: unknown): Doc | null {
  if (!isObj(raw) || !Array.isArray(raw.marks)) return null;
  const c = raw.crop;
  if (c != null && !(isObj(c) && isNum(c.x) && isNum(c.y) && isNum(c.w) && isNum(c.h))) return null;
  return { marks: raw.marks.filter(isMark), crop: c == null ? null : { x: c.x as number, y: c.y as number, w: c.w as number, h: c.h as number } };
}

/** The marks kept with clip `id`, for the editor's `seed`; null when there are none or they cannot be read. */
export async function loadClipMarks(id: number): Promise<Doc | null> {
  try {
    return asDoc(await clipMarks(id));
  } catch {
    return null;
  }
}

const REFUSED: Record<string, TKey> = {
  secret: "clips.marks.secret",
  off: "clips.marks.off",
  "not-image": "clips.marks.notImage",
  "too-large": "clips.marks.tooLarge",
  busy: "clips.marks.busy",
  lacking: "clips.marks.lacking",
};

/**
 * Keeps clip `id`'s marks as the editor reports them: the last doc is written once drawing pauses for `waitMs`;
 * `flush` writes a pending one now (leaving the editor). One save runs at a time: a doc reported while one is in
 * flight is saved after it (only the newest), so an earlier save never lands over a later one, and `flush`
 * resolves once every save has finished. A refusal or failure calls `onRefused` with a sentence in the window's
 * language that names no value.
 */
export function keepClipMarks(id: number, onRefused: (text: string) => void, waitMs = 600): { save(doc: Doc): void; flush(): Promise<void> } {
  let pending: Doc | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  // A CLI without `clip marks` is told once; nothing more is sent to it.
  let lacking = false;
  const once = async (doc: Doc) => {
    if (lacking) return;
    try {
      const r = await saveClipMarks(id, doc);
      if (!r.ok && r.reason === "lacking") lacking = true;
      if (!r.ok) onRefused(REFUSED[r.reason] ? t("clips.marks.refused", { why: t(REFUSED[r.reason]!) }) : t("clips.marks.failed"));
    } catch {
      onRefused(t("clips.marks.failed"));
    }
  };
  /** Saves the pending doc, and whatever becomes pending meanwhile, one after another. */
  const drain = (): Promise<void> => {
    if (!running) {
      running = (async () => {
        while (pending) {
          const doc = pending;
          pending = null;
          await once(doc);
        }
      })().finally(() => {
        running = null;
      });
    }
    return running;
  };
  const write = async () => {
    if (timer) clearTimeout(timer);
    timer = null;
    // A save in flight picks up the pending doc when it ends; wait for that run, and start one if none is going.
    while (running || pending) await drain();
  };
  return {
    save(doc) {
      pending = doc;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void write(), waitMs);
    },
    flush: write,
  };
}
