import { describe, expect, it, vi } from "vitest";
import { createReviewDrafts } from "./review-drafts.js";

describe("review drafts store", () => {
  it("keeps drafts per session and checkout; add, edit, remove and drop-after-send touch only their own", () => {
    const s = createReviewDrafts();
    const seen = vi.fn();
    const off = s.subscribe(seen);
    const a = s.add("claude/w/a", undefined, { file: "x.ts", line: 1, text: "one" });
    s.add("claude/w/a", "/r/two", { file: "x.ts", line: 1, text: "other checkout" });
    s.add("claude/w/b", undefined, { file: "x.ts", line: 1, text: "other session" });
    expect(s.list("claude/w/a", undefined).map((d) => d.text)).toEqual(["one"]);
    expect(s.list("claude/w/a", "/r/two").map((d) => d.text)).toEqual(["other checkout"]);
    // An id from one review does nothing in another.
    s.edit("claude/w/b", undefined, a, "hijack");
    s.remove("claude/w/b", undefined, a);
    expect(s.list("claude/w/a", undefined).map((d) => d.text)).toEqual(["one"]);
    s.edit("claude/w/a", undefined, a, "one, edited");
    expect(s.list("claude/w/a", undefined)[0].text).toBe("one, edited");
    const b = s.add("claude/w/a", undefined, { file: "y.ts", line: 2, text: "two" });
    s.drop("claude/w/a", undefined, [a]);
    expect(s.list("claude/w/a", undefined).map((d) => d.id)).toEqual([b]);
    s.remove("claude/w/a", undefined, b);
    expect(s.list("claude/w/a", undefined)).toEqual([]);
    expect(s.list("claude/w/b", undefined)).toHaveLength(1);
    expect(seen.mock.calls.length).toBeGreaterThan(0);
    off();
  });

  it("an unchanged review hands back the same list, so a reader does not re-render for nothing", () => {
    const s = createReviewDrafts();
    s.add("k", undefined, { file: "x", line: 1, text: "t" });
    expect(s.list("k", undefined)).toBe(s.list("k", undefined));
    expect(s.list("none", undefined)).toBe(s.list("none", undefined));
  });

  it("a send in flight is the store's, per session and checkout: once begun no second begins, its drafts are locked, new ones are not", () => {
    const s = createReviewDrafts();
    const a = s.add("k", undefined, { file: "x", line: 1, text: "one" });
    expect(s.sendState("k", undefined)).toEqual({ sending: null, error: null });
    expect(s.begin("k", undefined, [a])).toBe(true);
    // A second Send (a remounted page, a double click) does not go.
    expect(s.begin("k", undefined, [a])).toBe(false);
    expect(s.sendState("k", undefined).sending).toEqual([a]);
    // Another checkout of the same session is not sending.
    expect(s.sendState("k", "/r/two")).toEqual({ sending: null, error: null });
    s.edit("k", undefined, a, "changed while sending");
    s.remove("k", undefined, a);
    expect(s.list("k", undefined).map((d) => d.text)).toEqual(["one"]);
    const b = s.add("k", undefined, { file: "y", line: 2, text: "written meanwhile" });
    s.edit("k", undefined, b, "written meanwhile, edited");
    s.settle("k", undefined);
    expect(s.list("k", undefined).map((d) => d.text)).toEqual(["written meanwhile, edited"]);
    expect(s.sendState("k", undefined)).toEqual({ sending: null, error: null });
  });

  it("a failed send keeps every draft, unlocks them and keeps the reason until the next send begins", () => {
    const s = createReviewDrafts();
    const a = s.add("k", undefined, { file: "x", line: 1, text: "one" });
    s.begin("k", undefined, [a]);
    s.settle("k", undefined, "Not sent: boom");
    expect(s.sendState("k", undefined)).toEqual({ sending: null, error: "Not sent: boom" });
    s.edit("k", undefined, a, "one, again");
    expect(s.list("k", undefined)[0].text).toBe("one, again");
    expect(s.begin("k", undefined, [a])).toBe(true);
    expect(s.sendState("k", undefined).error).toBeNull();
    s.settle("k", undefined);
    expect(s.list("k", undefined)).toEqual([]);
    s.setError("k", undefined, "Too long");
    expect(s.sendState("k", undefined)).toEqual({ sending: null, error: "Too long" });
    // An unchanged state is the same object, so a reader does not re-render for nothing.
    expect(s.sendState("k", undefined)).toBe(s.sendState("k", undefined));
  });
});
