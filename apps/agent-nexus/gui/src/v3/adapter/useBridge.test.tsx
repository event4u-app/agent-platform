import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { bridgeLine, liveIndices, useBridge, type BridgeDeps } from "./useBridge.js";
import type * as ipc from "../../ipc.js";
import type { VoiceInput } from "../../voice/autosend.js";
import { setLangForTests } from "../../i18n/index.js";

afterEach(cleanup);

function fake() {
  let line: (l: string) => void = () => {};
  let close: (c: number | null) => void = () => {};
  const sent: object[] = [];
  const deps: BridgeDeps = {
    history: vi.fn(async () => ({ events: [{ t: "turn", id: "h", at: null }, { t: "message", id: "h", role: "user", text: "earlier", images: 0 }] as never, from: 0, earlierPrompts: 0 })),
    open: vi.fn(async (_spec: ipc.BridgeSpec, onLine: (l: string) => void, onClose: (c: number | null) => void) => {
      line = onLine;
      close = onClose;
      return { send: async (c: object) => void sent.push(c), kill: async () => {} };
    }),
  };
  return { deps, sent, emit: (o: object) => line(JSON.stringify(o)), end: (c: number | null) => close(c) };
}

let api: ReturnType<typeof useBridge> | null = null;
function Probe({ spec, deps }: { spec: ipc.BridgeSpec | null; deps: BridgeDeps }) {
  api = useBridge(spec, deps);
  return <p>{`${api.status} · ${api.events.length} · q${api.queued} · ${api.session?.key ?? "-"} · ${api.error ?? ""}`}</p>;
}
const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});

describe("useBridge", () => {
  it("a chat closed while its bridge was starting closes that bridge once it is up, so it never holds the session", async () => {
    const f = fake();
    let started: () => void = () => {};
    const gate = new Promise<void>((r) => (started = r));
    const open = f.deps.open;
    const deps: BridgeDeps = { ...f.deps, open: async (...a) => (await gate, open(...a)) };
    const { unmount } = render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={deps} />);
    await flush();
    unmount();
    started();
    await flush();
    expect(f.sent).toEqual([{ cmd: "close" }]);
  });

  it("a turn left open in the history is not a running turn; only the bridge's own turn and turn.end move it", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    expect(api!.turnOpen).toBe(false);
    f.emit({ event: { t: "turn", id: "l1", at: null } });
    await flush();
    expect(api!.turnOpen).toBe(true);
    f.emit({ event: { t: "turn.end", ok: true, durationMs: 1, costUsd: null } });
    await flush();
    expect(api!.turnOpen).toBe(false);
    f.emit({ event: { t: "turn", id: "l2", at: null } });
    f.emit({ bridge: "exit", code: 1 });
    await flush();
    expect(api!.turnOpen).toBe(false);
  });

  it("history first, then live events; session, queue, exit; commands go out as JSON", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    expect(f.deps.history).toHaveBeenCalledWith("claude/w/s1");
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    f.emit({ bridge: "session", key: "claude/w/s1", model: "m", mode: "default", commands: ["compact"] });
    f.emit({ event: { t: "message.delta", id: "m:0", text: "hi" } });
    f.emit({ bridge: "queued", count: 2 });
    await flush();
    expect(screen.getByText(/^ready · 3 · q2 · claude\/w\/s1 ·$/)).toBeTruthy();
    api!.send("go", [{ path: "a.ts" }]);
    api!.approve("r1", true);
    api!.answer("q1", { "Colour?": "Blue" });
    api!.setMode("plan");
    api!.interrupt();
    await flush();
    expect(f.sent).toEqual([
      { cmd: "send", text: "go", attachments: [{ path: "a.ts" }] },
      { cmd: "approve", id: "r1", always: true },
      { cmd: "answer", id: "q1", answers: { "Colour?": "Blue" } },
      { cmd: "set-mode", mode: "plan" },
      { cmd: "interrupt" },
    ]);
    expect(api!.mode).toBe("plan");
    f.emit({ bridge: "exit", code: 0 });
    await flush();
    expect(screen.getByText(/^closed/)).toBeTruthy();
  });

  it("a start error is shown; a new chat reads no history; unmounting closes the bridge", async () => {
    const f = fake();
    const { unmount } = render(<Probe spec={{ new: { profile: "w", provider: "claude", cwd: "/r" }, mode: "default" }} deps={f.deps} />);
    await flush();
    expect(f.deps.history).not.toHaveBeenCalled();
    f.emit({ bridge: "error", message: "spawn claude ENOENT" });
    await flush();
    expect(screen.getByText("error · 0 · q0 · - · spawn claude ENOENT")).toBeTruthy();
    unmount();
    await flush();
    expect(f.sent.at(-1)).toEqual({ cmd: "close" });
  });

  it("a bridge error without its own message is said in the window's language", async () => {
    setLangForTests("de");
    try {
      const f = fake();
      render(<Probe spec={{ new: { profile: "w", provider: "claude", cwd: "/r" }, mode: "default" }} deps={f.deps} />);
      await flush();
      f.emit({ bridge: "error" });
      await flush();
      expect(api!.error).toBe("Fehler in der Chat-Verbindung");
      expect(screen.queryByText(/bridge error/)).toBeNull();
    } finally {
      setLangForTests("en");
    }
  });

  it("bridgeLine ignores what is not the bridge's JSON", () => {
    expect(bridgeLine("not json")).toEqual({});
    expect(bridgeLine(JSON.stringify({ other: 1 }))).toEqual({});
    expect(bridgeLine(JSON.stringify({ bridge: "session", key: "k", commands: ["a", 1] })).bridge?.commands).toEqual(["a"]);
  });
});

describe("a clear announces its successor (road-to-a-window-that-keeps-its-conversation 1.2)", () => {
  it("the session line with clearedFrom moves the chat to the new key and says what was carried; the bridge does not restart", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s1", model: "m", mode: "default", commands: [] });
    await flush();
    expect(api!.cleared).toBeNull();
    f.emit({ bridge: "session", key: "claude/w/s2", model: "m", mode: "default", commands: [], clearedFrom: "claude/w/s1", carry: { kind: "handoff", pins: 2, automatic: true } });
    await flush();
    expect(api!.session?.key).toBe("claude/w/s2");
    expect(api!.cleared).toEqual({ from: "claude/w/s1", key: "claude/w/s2", carry: { kind: "handoff", pins: 2, automatic: true } });
    expect(f.deps.open).toHaveBeenCalledTimes(1);
    // A refused or failed clear leaves the window where it was.
    f.emit({ bridge: "clear-failed", message: "nope" });
    await flush();
    expect(api!.session?.key).toBe("claude/w/s2");
  });

  it("a clear that waits for the first message is pending until the successor's session, a failure or the end (3.6)", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s1", model: "m", commands: [] });
    expect(api!.clearWaiting).toBeFalsy();
    f.emit({ bridge: "clear-waiting" });
    await flush();
    expect(api!.clearWaiting).toBe(true);
    f.emit({ bridge: "session", key: "claude/w/s2", model: "m", mode: "default", commands: [], clearedFrom: "claude/w/s1" });
    await flush();
    expect(api!.clearWaiting).toBe(false);
    f.emit({ bridge: "clear-waiting" });
    await flush();
    f.emit({ bridge: "clear-failed", message: "nope" });
    await flush();
    expect(api!.clearWaiting).toBe(false);
    f.emit({ bridge: "clear-waiting" });
    await flush();
    f.emit({ bridge: "exit", code: 0 });
    await flush();
    expect(api!.clearWaiting).toBe(false);
  });

  it("the pending-clear note stays through a first send the bridge rejected, and goes when the successor's session arrives (3.6)", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s1", model: "m", commands: [] });
    f.emit({ bridge: "clear-waiting" });
    await flush();
    act(() => void api!.send("first", [{ path: "gone.png" }]));
    await flush();
    expect(api!.clearWaiting).toBe(true);
    f.emit({ bridge: "error", message: "attachment gone.png vanished" });
    await flush();
    expect(api!.clearWaiting).toBe(true);
    act(() => void api!.send("again"));
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s2", model: "m", mode: "default", commands: [], clearedFrom: "claude/w/s1" });
    await flush();
    expect(api!.clearWaiting).toBe(false);
  });

  it("bridgeLine reads clearedFrom and a well-formed carry; a malformed carry is dropped", () => {
    const b = bridgeLine(JSON.stringify({ bridge: "session", key: "k2", clearedFrom: "k1", carry: { kind: "note", pins: 1 } })).bridge!;
    expect(b.clearedFrom).toBe("k1");
    expect(b.carry).toEqual({ kind: "note", pins: 1 });
    expect(bridgeLine(JSON.stringify({ bridge: "session", key: "k2", clearedFrom: "k1", carry: { kind: "x" } })).bridge!.carry).toBeUndefined();
  });
});

describe("closing a chat on purpose (road-to-sessions-that-come-back)", () => {
  it("close() tells the bridge the person closed it, so the session is not shown as paused; an unmount does not", async () => {
    const f = fake();
    const { unmount } = render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    act(() => void api!.close());
    await flush();
    unmount();
    await flush();
    expect(f.sent).toEqual([{ cmd: "close", reason: "user" }, { cmd: "close" }]);
  });
});

describe("the next-prompt suggestion (prompt-suggestions)", () => {
  it("holds the agent's suggestion until the next turn starts or something is sent", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    f.emit({ bridge: "suggestion", text: "run the tests" });
    await flush();
    expect(api!.suggestion).toBe("run the tests");
    f.emit({ event: { t: "turn", id: "t2", at: null } });
    await flush();
    expect(api!.suggestion).toBeNull();
    f.emit({ bridge: "suggestion", text: "commit it" });
    await flush();
    act(() => void api!.send("something else"));
    await flush();
    expect(api!.suggestion).toBeNull();
  });

  it("command sends the raw line over the bridge; a refused clear shows its one sentence and the chat stays", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    act(() => void api!.command!({ cmd: "clear", carry: { kind: "none" } }));
    await flush();
    expect(f.sent).toContainEqual({ cmd: "clear", carry: { kind: "none" } });
    f.emit({ bridge: "clear-refused", reason: "turn" });
    await flush();
    expect(api!.notice).toEqual({ text: "A turn is running. Wait for it to end or stop it, then try again.", error: false });
    expect(api!.status).toBe("ready");
  });

  it("a clear that failed says why and the window stays on the old session", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s1", model: "m", commands: [] });
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    f.emit({ bridge: "clear-failed", message: "no space" });
    await flush();
    expect(api!.notice).toEqual({ text: "The chat could not be cleared: no space", error: true });
    expect(api!.session?.key).toBe("claude/w/s1");
    expect(api!.cleared).toBeNull();
    // The next message the person sends takes the line away.
    act(() => void api!.send("hi"));
    expect(api!.notice).toBeNull();
  });

  it("a session line with clearedFrom adds one cleared notice (with its carry) to the live events; a re-read timeline's copy does not double it (review 10)", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s2", model: "m", mode: "default", commands: [], clearedFrom: "claude/w/s1", carry: { kind: "note", pins: 1 } });
    f.emit({ bridge: "session", key: "claude/w/s2", model: "m", mode: "default", commands: [] });
    await flush();
    const notices = api!.events.filter((e) => e.t === "notice" && e.kind === "cleared");
    expect(notices).toEqual([{ t: "notice", id: "cleared:claude/w/s2", kind: "cleared", text: "", carry: { kind: "note", pins: 1 } }]);
  });

  it("allEvents drops the live cleared notice when the re-read history already has it (review 10)", async () => {
    const f = fake();
    const notice = { t: "notice", id: "cleared:claude/w/s2", kind: "cleared", text: "", carry: { kind: "none" } };
    const history = vi.fn(async (_k: string, from?: number, all?: boolean) => ({ events: (all ? [{ t: "turn", id: "h", at: null }, notice] : [{ t: "turn", id: "h", at: null }]) as never, from: all ? 0 : 3, earlierPrompts: 1 }));
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={{ ...f.deps, history }} />);
    await flush();
    f.emit({ bridge: "session", key: "claude/w/s2", model: "m", mode: "default", commands: [], clearedFrom: "claude/w/s1", carry: { kind: "none" } });
    await flush();
    const all = await api!.allEvents();
    expect(all.filter((e) => e.t === "notice" && e.kind === "cleared")).toHaveLength(1);
  });

  it("a compact the bridge refused says why, in one sentence, and sends nothing more (R2)", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "compact-refused", reason: "turn" });
    await flush();
    expect(api!.notice).toEqual({ text: "Compact did not run: a turn is running. Wait for it to end first.", error: false });
    f.emit({ bridge: "compact-refused", reason: "from-the-future" });
    await flush();
    expect(api!.notice?.text).toBe("Compact did not run: the chat is busy.");
  });
  it("a spoken send carries its label as the session contract's input (mode, seen); a typed send is unchanged", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    api!.send("typed", []);
    // The composer's full label; the bridge gets only what the session contract carries.
    const spoken: VoiceInput = { mode: "voice", seen: true, start: 42, engine: "file" };
    api!.send("spoken", [], spoken);
    api!.send("auto", [], { ...spoken, seen: false });
    await flush();
    expect(JSON.stringify(f.sent[0])).toBe('{"cmd":"send","text":"typed"}');
    expect(f.sent[1]).toEqual({ cmd: "send", text: "spoken", input: { mode: "voice", seen: true } });
    expect(f.sent[2]).toEqual({ cmd: "send", text: "auto", input: { mode: "voice", seen: false } });
  });

  it("send says whether the bridge took the write: true once written, false with no bridge or a refused write, never a rejection", async () => {
    const f = fake();
    render(<Probe spec={null} deps={f.deps} />);
    await flush();
    // No bridge process at all: nothing could take it.
    await expect(api!.send("nobody")).resolves.toBe(false);
    cleanup();
    let refuse = false;
    const deps: BridgeDeps = {
      ...f.deps,
      open: async (...a) => {
        const p = await f.deps.open(...a);
        return { ...p, send: async (c: object) => (refuse ? Promise.reject(new Error("pipe closed")) : p.send(c)) };
      },
    };
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    let ok: boolean | void | undefined;
    await act(async () => void (ok = await api!.send("go")));
    expect(ok).toBe(true);
    refuse = true;
    await act(async () => void (ok = await api!.send("lost")));
    expect(ok).toBe(false);
    // The refused write still shows where it happened.
    expect(api!.events.at(-1)).toEqual({ t: "error", message: "pipe closed" });
  });
});

describe("the live count (voice reads only what arrives live)", () => {
  it("counts appended events only: history and an earlier page in front never move it; a new bridge starts at 0", async () => {
    const f = fake();
    f.deps.history = vi.fn(async (_k: string, before?: number) =>
      before === undefined
        ? { events: [{ t: "question.requested", id: "hq", questions: [{ question: "Old?", options: ["a", "b"] }] }] as never, from: 4, earlierPrompts: 1 }
        : { events: [{ t: "turn", id: "e", at: null }] as never, from: 0, earlierPrompts: 0 },
    );
    const { rerender } = render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    expect(api!.live).toBe(0);
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    f.emit({ event: { t: "turn", id: "l1", at: null } });
    f.emit({ event: { t: "question.requested", id: "lq", questions: [{ question: "New?", options: ["x", "y"] }] } });
    await flush();
    expect(api!.live).toBe(2);
    await act(() => api!.loadEarlier());
    expect(api!.events).toHaveLength(4);
    expect(api!.live).toBe(2);
    expect(liveIndices(api!.events.length, api!.live, 0).map((i) => (api!.events[i] as { id: string }).id)).toEqual(["l1", "lq"]);
    expect(liveIndices(api!.events.length, api!.live, 1)).toEqual([3]);
    rerender(<Probe spec={{ key: "claude/w/s2", mode: "default" }} deps={f.deps} />);
    await flush();
    expect(api!.live).toBe(0);
  });

  it("a replay the bridge sends before it is ready (Codex thread/read, ACP session/load) is shown but never counted live, and its cards are stale", async () => {
    const f = fake();
    f.deps.history = vi.fn(async () => ({ events: [] as never, from: 0, earlierPrompts: 0 }));
    render(<Probe spec={{ key: "codex/w/t1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ event: { t: "turn", id: "r1", at: null } });
    f.emit({ event: { t: "question.requested", id: "rq", questions: [{ question: "Replayed?", options: ["a", "b"] }] } });
    f.emit({ event: { t: "turn.end", ok: true, durationMs: null, costUsd: null } });
    await flush();
    expect(api!.events).toHaveLength(3);
    expect(api!.live).toBe(0);
    expect(api!.stale.has("rq")).toBe(true);
    expect(api!.turnOpen).toBe(false);
    f.emit({ bridge: "ready", key: "codex/w/t1", mode: "default" });
    f.emit({ event: { t: "question.requested", id: "lq", questions: [{ question: "Live?", options: ["x", "y"] }] } });
    await flush();
    expect(api!.live).toBe(1);
    expect(liveIndices(api!.events.length, api!.live, 0).map((i) => (api!.events[i] as { id: string }).id)).toEqual(["lq"]);
    expect(api!.stale.has("lq")).toBe(false);
  });

  it("liveIndices never reaches before the start and is empty when nothing new came", () => {
    expect(liveIndices(3, 2, 2)).toEqual([]);
    expect(liveIndices(1, 5, 0)).toEqual([0]);
    expect(liveIndices(0, 0, 0)).toEqual([]);
  });
});

describe("deliver: how many images the chat showed for one send (review M4)", () => {
  it("settles with the image count of the user message the bridge shows for it, 0 when it refused it or Stop dropped it from the queue", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    const png = [{ image: { mediaType: "image/png", data: "iVBORw0KGgo=" } }];
    let shown: number | null = null;
    void api!.deliver!("a", png).then((n) => (shown = n));
    await flush();
    expect(f.sent).toEqual([{ cmd: "send", text: "a", attachments: png }]);
    expect(shown).toBeNull();
    act(() => f.emit({ event: { t: "message", id: "l1", role: "user", text: "a", images: 1 } }));
    await flush();
    expect(shown).toBe(1);

    let refused: number | null = null;
    void api!.deliver!("b", png).then((n) => (refused = n));
    await flush();
    act(() => f.emit({ bridge: "error", message: "the image is larger than 5 MB" }));
    await flush();
    expect(refused).toBe(0);

    // A text send ahead of it is matched first: its message does not settle the picture's send.
    api!.send("text first", []);
    let queued: number | null = null;
    void api!.deliver!("c", png).then((n) => (queued = n));
    await flush();
    act(() => f.emit({ event: { t: "message", id: "l2", role: "user", text: "text first", images: 0 } }));
    act(() => f.emit({ bridge: "queued", count: 1 }));
    await flush();
    expect(queued).toBeNull();
    act(() => api!.interrupt());
    await flush();
    expect(queued).toBe(0);
  });

  it("a bridge that ends settles every waiting send with 0", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    let shown: number | null = null;
    void api!.deliver!("a", [{ image: { mediaType: "image/png", data: "iVBORw0KGgo=" } }]).then((n) => (shown = n));
    await flush();
    act(() => f.emit({ bridge: "exit", code: 0 }));
    await flush();
    expect(shown).toBe(0);
  });
});

describe("a clip put into the composer from outside (clips C7)", () => {
  it("each draft line is queued for the composer with its own number and a one-line notice; nothing is sent", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    f.emit({ bridge: "draft", text: "from a clip", attachments: [] });
    await flush();
    expect(api!.drafts).toEqual([{ seq: 1, text: "from a clip", attachments: [] }]);
    expect(api!.notice).toEqual({ text: "A clip was put into your message from outside this window; review it and press Send.", error: false });
    f.emit({ bridge: "draft", text: "again", attachments: [] });
    await flush();
    expect(api!.drafts!.map((d) => d.seq)).toEqual([1, 2]);
    expect(f.sent).toEqual([]);
  });

  it("two drafts in the same batch are both kept, in order, until the composer says it took them", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    await act(async () => {
      f.emit({ bridge: "draft", text: "first", attachments: [] });
      f.emit({ bridge: "draft", text: "second", attachments: [] });
    });
    expect(api!.drafts!.map((d) => d.text)).toEqual(["first", "second"]);
    act(() => api!.takeDrafts!(api!.drafts![0]!.seq));
    expect(api!.drafts!.map((d) => d.text)).toEqual(["second"]);
    act(() => api!.takeDrafts!(api!.drafts![0]!.seq));
    expect(api!.drafts).toEqual([]);
  });
});

describe("a Space entry given to a session (road-to-a-memory-that-travels-with-its-owner 3.3)", () => {
  it("goes into the composer as a draft with a notice; the window sends nothing by itself", async () => {
    const f = fake();
    render(<Probe spec={{ key: "claude/w/s1", mode: "default" }} deps={f.deps} />);
    await flush();
    f.emit({ bridge: "ready", key: "claude/w/s1", mode: "default" });
    await flush();
    const before = f.sent.length;
    act(() => api!.putDraft!("Idea\n\nthe body"));
    expect(api!.drafts).toEqual([{ seq: 1, text: "Idea\n\nthe body", attachments: [] }]);
    expect(api!.notice).toEqual({ text: "A Space entry was put into your message; review it and press Send.", error: false });
    expect(f.sent.length).toBe(before);
  });
});
