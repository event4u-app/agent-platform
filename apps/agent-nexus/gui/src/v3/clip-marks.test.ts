/** Marks beside a clip, on the app's side (roadmap step 7.2): read through `clip marks get`, written through
 *  `clip marks set` once the person stops drawing, and a refusal said in the window's language. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ clipMarks: vi.fn(), saveClipMarks: vi.fn() }));
vi.mock("../ipc.js", () => ipc);

import { setLangForTests } from "../i18n/index.js";
import type { Doc } from "./image-editor/annotate.js";
import { asDoc, keepClipMarks, loadClipMarks } from "./clip-marks.js";

const DOC: Doc = { marks: [{ id: "m1", kind: "text", color: "#111111", size: 18, at: { x: 4, y: 5 }, text: "here" }], crop: null };

beforeEach(() => {
  vi.useFakeTimers();
  ipc.clipMarks.mockReset();
  ipc.saveClipMarks.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  setLangForTests("en");
});

describe("asDoc", () => {
  it("takes the editor's shape and nothing else", () => {
    expect(asDoc(DOC)).toEqual(DOC);
    expect(asDoc({ marks: [], crop: { x: 1, y: 2, w: 3, h: 4 } })).toEqual({ marks: [], crop: { x: 1, y: 2, w: 3, h: 4 } });
    for (const bad of [null, [], "x", { marks: "no" }, { marks: [], crop: { x: "1" } }]) expect(asDoc(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("asDoc against what annotate.ts draws", () => {
  const ok: Doc["marks"] = [
    { id: "a", kind: "arrow", color: "#ef4444", width: 4, a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, style: "curved", bend: 12 },
    { id: "r", kind: "rect", color: "#ef4444", width: 2, a: { x: 1, y: 2 }, b: { x: 3, y: 4 } },
    { id: "h", kind: "highlight", color: "#facc15", a: { x: 1, y: 2 }, b: { x: 3, y: 4 } },
    { id: "p", kind: "pixelate", a: { x: 1, y: 2 }, b: { x: 3, y: 4 } },
    { id: "pen", kind: "pen", color: "#111111", width: 3, points: [{ x: 1, y: 1 }, { x: 2, y: 2 }] },
    { id: "t", kind: "text", color: "#111111", size: 18, at: { x: 4, y: 5 }, text: "here" },
    { id: "c", kind: "counter", color: "#ef4444", size: 28, at: { x: 4, y: 5 }, order: 1 },
  ];

  it("keeps every well-formed mark", () => {
    expect(asDoc({ marks: ok, crop: null })).toEqual({ marks: ok, crop: null });
  });

  it("drops a mark that would crash or mis-draw, keeps the rest", () => {
    const bad = [
      { id: 7, kind: "pen", color: "#111111", width: 3 },
      { id: "pen2", kind: "pen", color: "#111111", width: 3 },
      { id: "pen3", kind: "pen", color: "#111111", width: 3, points: [{ x: "1", y: 2 }] },
      { id: "t2", kind: "text", color: "#111111", size: 18, at: { x: 4, y: 5 } },
      { id: "t3", kind: "text", color: 5, size: 18, at: { x: 4, y: 5 }, text: "x" },
      { id: "a2", kind: "arrow", color: "#111111", width: 4, a: { x: 1, y: 2 } },
      { id: "a3", kind: "arrow", color: "#111111", width: 4, a: { x: 1, y: 2 }, b: { x: 1, y: 2 }, style: "zigzag" },
      { id: "a4", kind: "arrow", color: "#111111", width: Number.NaN, a: { x: 1, y: 2 }, b: { x: 1, y: 2 } },
      { id: "c2", kind: "counter", color: "#111111", size: 28, at: { x: 4, y: 5 } },
      { id: "h2", kind: "highlight", a: { x: 1, y: 2 }, b: { x: 3, y: 4 } },
      { id: "b2", kind: "blur", a: null, b: { x: 3, y: 4 } },
      null,
      "x",
    ];
    expect(asDoc({ marks: [...bad, ok[4]], crop: null })).toEqual({ marks: [ok[4]], crop: null });
  });
});

describe("loadClipMarks", () => {
  it("is the kept doc, or null when there is none, it does not read, or the CLI fails", async () => {
    ipc.clipMarks.mockResolvedValueOnce(DOC);
    expect(await loadClipMarks(3)).toEqual(DOC);
    expect(ipc.clipMarks).toHaveBeenCalledWith(3);
    ipc.clipMarks.mockResolvedValueOnce(null);
    expect(await loadClipMarks(3)).toBeNull();
    ipc.clipMarks.mockResolvedValueOnce({ marks: 1 });
    expect(await loadClipMarks(3)).toBeNull();
    ipc.clipMarks.mockRejectedValueOnce(new Error("no clip 3"));
    expect(await loadClipMarks(3)).toBeNull();
  });
});

describe("keepClipMarks", () => {
  it("saves the last doc once drawing pauses, and flush saves what is pending", async () => {
    ipc.saveClipMarks.mockResolvedValue({ ok: true, bytes: 10 });
    const keep = keepClipMarks(8, vi.fn());
    keep.save({ marks: [], crop: null });
    keep.save(DOC);
    expect(ipc.saveClipMarks).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(700);
    expect(ipc.saveClipMarks).toHaveBeenCalledTimes(1);
    expect(ipc.saveClipMarks).toHaveBeenCalledWith(8, DOC);
    keep.save({ marks: [], crop: null });
    await keep.flush();
    expect(ipc.saveClipMarks).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(700);
    expect(ipc.saveClipMarks).toHaveBeenCalledTimes(2);
  });

  it("one save at a time: a later doc waits for the earlier save, and flush waits for every save", async () => {
    const done: Array<() => void> = [];
    ipc.saveClipMarks.mockImplementation(() => new Promise((res) => done.push(() => res({ ok: true, bytes: 1 }))));
    const keep = keepClipMarks(8, vi.fn());
    const first: Doc = { marks: [], crop: null };
    keep.save(first);
    await vi.advanceTimersByTimeAsync(700);
    expect(ipc.saveClipMarks).toHaveBeenCalledTimes(1);
    keep.save(DOC);
    await vi.advanceTimersByTimeAsync(700);
    expect(ipc.saveClipMarks, "the second waits while the first is in flight").toHaveBeenCalledTimes(1);
    let flushed = false;
    const f = keep.flush().then(() => (flushed = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed).toBe(false);
    done.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc.saveClipMarks).toHaveBeenCalledTimes(2);
    expect(ipc.saveClipMarks).toHaveBeenLastCalledWith(8, DOC);
    expect(flushed, "flush waits for the newest save too").toBe(false);
    done.shift()!();
    await f;
    expect(flushed).toBe(true);
    expect(ipc.saveClipMarks).toHaveBeenCalledTimes(2);
  });

  it("flush while a save is in flight and nothing is pending still waits for that save", async () => {
    let finish: () => void = () => {};
    ipc.saveClipMarks.mockImplementation(() => new Promise((res) => (finish = () => res({ ok: true, bytes: 1 }))));
    const keep = keepClipMarks(8, vi.fn());
    keep.save(DOC);
    await vi.advanceTimersByTimeAsync(700);
    let flushed = false;
    const f = keep.flush().then(() => (flushed = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(flushed).toBe(false);
    finish();
    await f;
    expect(flushed).toBe(true);
  });

  it("a refusal is said in the window's language, naming no value", async () => {
    const said: string[] = [];
    ipc.saveClipMarks.mockResolvedValue({ ok: false, reason: "secret", message: "a GitHub token was found" });
    const keep = keepClipMarks(8, (text) => said.push(text));
    keep.save(DOC);
    await keep.flush();
    expect(said).toEqual(["The marks were not saved: a text mark looks like a password or key. Remove it and draw on."]);
    setLangForTests("de");
    ipc.saveClipMarks.mockResolvedValue({ ok: false, reason: "off", message: "" });
    keep.save(DOC);
    await keep.flush();
    expect(said[1]).toBe("Die Markierungen wurden nicht gespeichert: Der Clip-Verlauf ist aus.");
    ipc.saveClipMarks.mockRejectedValue(new Error("spawn failed"));
    keep.save(DOC);
    await keep.flush();
    expect(said[2]).toBe("Die Markierungen wurden nicht gespeichert.");
  });
});
