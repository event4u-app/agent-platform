// The window's reading of `agent-nexus space … --json` (road-to-a-memory-that-travels-with-its-owner 3.1–3.3): the CLI's
// answers as Agent Space and the bridge print them, reshaped for the Space page. Pure.
import { describe, expect, it } from "vitest";

import { captureTitle, entryFromShown, firstLine, parseHand, parseList, parseShown, parseStatus, spaceAddArgs, spaceFailure, spaceHandArgs } from "./space-bridge.js";

describe("space bridge answers", () => {
  it("status: not installed carries the install line; installed carries the version", () => {
    expect(parseStatus({ contract: 1, installed: false, install: "npm install -g @event4u/agent-space" })).toEqual({ installed: false, install: "npm install -g @event4u/agent-space" });
    expect(parseStatus({ contract: 1, installed: true, version: "0.1.0" })).toEqual({ installed: true, version: "0.1.0" });
    expect(parseStatus({ contract: 1, installed: true })).toEqual({ installed: true, version: null });
  });

  it("list: entries with their binding and each copy's state; a broken list item is dropped", () => {
    const got = parseList({
      contract: 1,
      vault: "personal",
      entries: [
        { id: "mj3k2p1qa-4f09c2", zone: "items", kind: "note", state: "open", title: "Idea", updated: "2026-12-10T09:00:00.000Z", project: "widget-app" },
        { id: "mj3k2p1qb-4f09c3", zone: "items", kind: "todo", state: "done", title: "Call", updated: "2026-12-10T09:00:00.000Z", due: "2026-12-12", handed: [{ handoff: "h-0123456789ab", intent: "note", repo: "/r/app", file: "agents/tmp/space-x-note.md", at: "2026-12-10T09:00:00.000Z", state: "consumed" }, { handoff: "h-0123456789ac", state: "elsewhere" }] },
        { id: "mj3k2p1qc-4f09c4", zone: "shared", kind: "knowledge", state: "open", title: "Team", updated: "2026-12-10T09:00:00.000Z", team: true },
        { zone: "items" },
      ],
      unreadable: ["/h/vaults/personal/items/x.md"],
    });
    expect(got.vault).toBe("personal");
    expect(got.unreadable).toBe(1);
    expect(got.entries.map((e) => e.id)).toEqual(["mj3k2p1qa-4f09c2", "mj3k2p1qb-4f09c3", "mj3k2p1qc-4f09c4"]);
    expect(got.entries[0]!.binding).toEqual({ project: "widget-app" });
    expect(got.entries[1]!.due).toBe("2026-12-12");
    expect(got.entries[1]!.handed).toEqual([
      { handoff: "h-0123456789ab", intent: "note", repo: "/r/app", file: "agents/tmp/space-x-note.md", at: "2026-12-10T09:00:00.000Z", state: "consumed" },
      { handoff: "h-0123456789ac", intent: null, repo: null, file: null, at: null, state: "elsewhere" },
    ]);
    expect(got.entries[2]!.binding).toEqual({ team: true });
    expect(got.entries[0]!.binding).not.toBeNull();
  });

  it("show: title, body, taint and binding from the header", () => {
    const s = parseShown({ contract: 1, vault: "personal", zone: "items", id: "mj3k2p1qa-4f09c2", hash: "ab", header: { kind: "note", state: "open", title: "From chat", taint: "session", product: "shop", updated: "2026-12-10T09:00:00.000Z", handed: ["h-0123456789ab"] }, body: "Line one\nLine two\n" });
    expect(s).toMatchObject({ id: "mj3k2p1qa-4f09c2", title: "From chat", body: "Line one\nLine two\n", taint: "session", binding: { product: "shop" } });
    // The entry as a list row: its handed ids, without a receipt read here.
    expect(entryFromShown(s).handed).toEqual([{ handoff: "h-0123456789ab", intent: null, repo: null, file: null, at: null, state: "elsewhere" }]);
    expect(parseShown({ contract: 1, id: "mj3k2p1qa-4f09c2", header: { title: "t" }, body: "" }).taint).toBeNull();
  });

  it("hand: preview and result fields, guard findings without their text", () => {
    const h = parseHand({ contract: 1, written: false, already: false, handoff: "h-0123456789ab", vault: "personal", entry: "mj3k2p1qa-4f09c2", intent: "note", repo: "/r/app", file: "agents/tmp/space-mj3k2p1qa-4f09c2-note.md", binding: { project: "widget-app" }, taint: "session", guard: { ok: false, findings: [{ rule: "aws", kind: "key", line: 9, column: 3 }] }, preview: "---\n<masked>\n", entry_hash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" });
    expect(h).toEqual({ entryHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", written: false, already: false, handoff: "h-0123456789ab", entry: "mj3k2p1qa-4f09c2", intent: "note", repo: "/r/app", file: "agents/tmp/space-mj3k2p1qa-4f09c2-note.md", binding: { project: "widget-app" }, taint: "session", guard: { ok: false, findings: [{ rule: "aws", kind: "key", line: 9, column: 3 }] }, preview: "---\n<masked>\n" });
    expect(parseHand({ contract: 1, written: true, already: true, binding: null, taint: null, guard: { ok: true } }).guard).toEqual({ ok: true, findings: [] });
    // An entry_hash that is no sha256 is none: a confirm needs a real one.
    for (const bad of [undefined, "", "abc", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef".toUpperCase(), 7]) expect(parseHand({ contract: 1, entry_hash: bad }).entryHash).toBe("");
  });

  it("failures: the bridge's own reasons, Agent Space's refusal, and an answer that is no JSON", () => {
    expect(spaceFailure({ contract: 1, installed: false, install: "npm i x", error: { reason: "not-installed", message: "Agent Space is not installed" } })).toEqual({ reason: "not-installed", message: "Agent Space is not installed", install: "npm i x" });
    expect(spaceFailure({ contract: 1, installed: true, error: { reason: "timeout", message: "m" } })).toEqual({ reason: "timeout", message: "m" });
    expect(spaceFailure({ contract: 1, error: { exit: 4, message: "refused", store: "space.hand", reason: "hit", findings: [{ rule: "aws", kind: "key", line: 2, column: 1, confidence: "high", masked: "AKIA…" }] } })).toEqual({ reason: "refused", message: "refused", exit: 4, findings: [{ rule: "aws", kind: "key", line: 2, column: 1 }] });
    expect(spaceFailure(null)).toEqual({ reason: "failed", message: "" });
  });

  it("add: kind and title in argv, the body on stdin only, taint when the text came from a session", () => {
    expect(spaceAddArgs({ kind: "note", title: "Idea" })).toEqual(["space", "add", "--kind", "note", "--title", "Idea", "--body-file", "-", "--json"]);
    expect(spaceAddArgs({ kind: "todo", title: "Call", taint: "session" })).toEqual(["space", "add", "--kind", "todo", "--title", "Call", "--taint", "session", "--body-file", "-", "--json"]);
  });

  it("hand: the preview has no --confirm; the confirm carries the previewed entry's hash", () => {
    expect(spaceHandArgs("mj3k2p1qa-4f09c2", "/r/app", "note")).toEqual(["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "/r/app", "--as", "note", "--json"]);
    expect(spaceHandArgs("mj3k2p1qa-4f09c2", "/r/app", "todo", { ifHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" })).toEqual(["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "/r/app", "--as", "todo", "--confirm", "--if-hash", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "--json"]);
  });

  it("a title is one line that is never read as an option; a filed message's title is its first line", () => {
    expect(captureTitle("  Buy\n milk ")).toBe("Buy milk");
    expect(captureTitle("- buy milk")).toBe("buy milk");
    expect(captureTitle("--json")).toBe("json");
    expect(captureTitle(" - ")).toBeNull();
    expect(firstLine("\n## Plan\nstep one")).toBe("Plan");
    expect(firstLine("x".repeat(200)).length).toBe(120);
  });
});
