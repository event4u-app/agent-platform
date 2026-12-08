// A screenshot request answered through its session's own composer (road-to-one-bar 9.2): the item links the
// composer; only a successful send of an image from that composer, while linked, answers it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatView } from "./chatview.js";
import { Composer } from "./composer.js";
import type { Chat } from "./adapter/chats.js";
import { dropShotLinks, forgetShotLinks, linkShot, requestPick, setShotAnswer, shotLinkOf } from "./shot-link.js";
import { V3Window, type V3Data } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { paneTab } from "./pane-tabs.test-helper.js";
import type { NeedItem } from "./needs.js";
import { useBridge, type BridgeDeps } from "./adapter/useBridge.js";
import type * as ipc from "../ipc.js";

const KEY = "claude/w/s";
const SHOT = "0123456789abcdef";

let answered: ReturnType<typeof vi.fn>;
beforeEach(() => {
  forgetShotLinks();
  answered = vi.fn();
  setShotAnswer(answered);
});
afterEach(() => {
  cleanup();
  setShotAnswer(null);
  forgetShotLinks();
});

function chat(over: Partial<Chat> = {}): Chat {
  return {
    events: [],
    live: 0,
    status: "ready",
    error: null,
    queued: 0,
    mode: "default",
    session: { key: KEY, model: "m", commands: [] },
    earlier: null,
    stale: new Set(),
    loadEarlier: vi.fn(async () => {}),
    allEvents: vi.fn(async () => []),
    send: vi.fn(async () => true),
    steer: vi.fn(),
    approve: vi.fn(),
    deny: vi.fn(),
    answer: vi.fn(),
    interrupt: vi.fn(),
    review: vi.fn(),
    setModel: vi.fn(),
    setMode: vi.fn(),
    close: vi.fn(),
    turnOpen: false,
    ...over,
  };
}

const picker = (container: HTMLElement) => container.querySelector('input[type="file"]') as HTMLInputElement;
/** The first bytes of a PNG: what the bridge reads an image by (src/bridge/attachments.ts sniffImage). */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
async function attach(container: HTMLElement, name = "shot.png", type = "image/png", bytes: Uint8Array<ArrayBuffer> = PNG) {
  fireEvent.change(picker(container), { target: { files: [new File([bytes], name, { type })] } });
  await waitFor(() => expect(screen.getByRole("button", { name: `Remove ${name}` })).toBeTruthy());
}
const send = async (text = "") => {
  if (text) fireEvent.change(screen.getByLabelText("Message"), { target: { value: text, selectionStart: text.length } });
  fireEvent.click(screen.getByRole("button", { name: /Send|Queue/ }));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

describe("the composer while linked to a screenshot request", () => {
  it("says where the picture goes, by the session's label, and an Attach request opens its picker", () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    render(<Composer running={false} queued={0} mode="default" onMode={vi.fn()} onSend={vi.fn()} onStop={vi.fn()} sessionKey={KEY} />);
    expect(screen.queryByText(/screenshot request/)).toBeNull();
    act(() => linkShot([KEY], { shot: SHOT, label: "Fix the login" }));
    expect(screen.getByText("Answering the screenshot request — goes to Fix the login")).toBeTruthy();
    act(() => requestPick([KEY]));
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });

  it("a request made before the composer is shown opens its picker once it mounts", () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    linkShot([KEY], { shot: SHOT, label: "S" });
    requestPick([KEY]);
    expect(click).not.toHaveBeenCalled();
    render(<Composer running={false} queued={0} mode="default" onMode={vi.fn()} onSend={vi.fn()} onStop={vi.fn()} sessionKey={KEY} />);
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });
});

describe("completing a screenshot request from its session's chat", () => {
  it("a successful send with an image while linked answers it exactly once and drops the link", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const b = chat();
    const { container } = render(<ChatView b={b} sessionKey={KEY} />);
    await attach(container);
    await send("here");
    expect(b.send).toHaveBeenCalledOnce();
    expect(answered.mock.calls).toEqual([[SHOT]]);
    expect(shotLinkOf(KEY)).toBeNull();
    expect(screen.queryByText(/screenshot request/)).toBeNull();
    await attach(container, "again.png");
    await send();
    expect(answered).toHaveBeenCalledOnce();
  });

  it("a send without an image, or after the image was removed, leaves it pending", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const { container } = render(<ChatView b={chat()} sessionKey={KEY} />);
    await send("only text");
    await attach(container);
    fireEvent.click(screen.getByRole("button", { name: "Remove shot.png" }));
    await send("still only text");
    await attach(container, "notes.txt", "text/plain", new TextEncoder().encode("notes"));
    await send();
    expect(answered).not.toHaveBeenCalled();
    expect(shotLinkOf(KEY)?.shot).toBe(SHOT);
  });

  it("a failed send leaves it pending", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const { container } = render(<ChatView b={chat({ send: vi.fn(async () => false) })} sessionKey={KEY} />);
    await attach(container);
    await send();
    expect(answered).not.toHaveBeenCalled();
    expect(shotLinkOf(KEY)?.shot).toBe(SHOT);
  });

  it("an image sent without the link, or in another session, does not answer it", async () => {
    const first = render(<ChatView b={chat()} sessionKey={KEY} />);
    await attach(first.container);
    await send();
    first.unmount();
    linkShot([KEY], { shot: SHOT, label: "S" });
    const other = render(<ChatView b={chat({ session: { key: "claude/w/other", model: "m", commands: [] } })} sessionKey="claude/w/other" />);
    await attach(other.container);
    await send();
    expect(answered).not.toHaveBeenCalled();
    expect(shotLinkOf(KEY)?.shot).toBe(SHOT);
  });

  it("when the item leaves the queue the link goes with no answer", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    dropShotLinks(new Set(["ffffffffffffffff"]));
    expect(shotLinkOf(KEY)).toBeNull();
    const { container } = render(<ChatView b={chat()} sessionKey={KEY} />);
    await attach(container);
    await send();
    expect(answered).not.toHaveBeenCalled();
  });

  it("a dismissed item whose send was already on its way is not answered", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    let done!: (ok: boolean) => void;
    const { container } = render(<ChatView b={chat({ send: vi.fn(() => new Promise<boolean>((r) => (done = r))) })} sessionKey={KEY} />);
    await attach(container);
    await send();
    dropShotLinks(new Set());
    await act(async () => done(true));
    expect(answered).not.toHaveBeenCalled();
  });
});

describe("where the window offers Attach (the session's chat runs here)", () => {
  const SESSION = "claude/work/aaaa1111";
  const item: NeedItem = { id: "n1", kind: "shot", subject: SESSION, session: SESSION, who: "client", what: "asks for a screenshot", verb: "Open session", since: new Date().toISOString(), version: "1", origin: "mcp", client: "client", shot: { id: SHOT, reason: "the login form" } };
  const buttons = (over: Partial<V3Data>) => {
    const base = data();
    const { container } = render(<V3Window data={{ ...base, needs: [item], ...over }} slots={slots} act={vi.fn()} />);
    paneTab("Needs you");
    return [...container.querySelectorAll('[data-need="n1"] button')].map((b) => b.textContent);
  };
  const bar = (over: Record<string, unknown>) => (k: string) => (k === SESSION ? ({ ...data().bar("s1")!, key: SESSION, ...over }) as ReturnType<V3Data["bar"]> : null);

  it("a session whose chat runs in this window: Attach and Dismiss", () => {
    expect(buttons({ bar: bar({ hosted: true, view: "chat" }), chatHere: (k) => k === SESSION })).toEqual(["Attach a picture…", "Dismiss"]);
  });

  it("a session hosted in an Agent Nexus terminal (no chat composer): Dismiss only", () => {
    expect(buttons({ bar: bar({ hosted: true, view: "terminal" }), chatHere: () => false })).toEqual(["Dismiss"]);
  });

  it("a session the window does not know: Dismiss only", () => {
    expect(buttons({ bar: () => null, chatHere: () => false })).toEqual(["Dismiss"]);
  });
});

describe("a draft belongs to its chat (review H2)", () => {
  it("an attachment made in chat A does not follow into chat B: B shows none and Send there carries none; A's draft is dropped", async () => {
    const OTHER = "claude/w/other";
    const a = chat();
    const b = chat({ session: { key: OTHER, model: "m", commands: [] } });
    linkShot([KEY], { shot: SHOT, label: "S" });
    // The window reuses one chat view for every chat tab: the same element, another session.
    const { container, rerender } = render(<ChatView b={a} sessionKey={KEY} />);
    await attach(container);
    expect(screen.getByText(/goes to S/)).toBeTruthy();
    rerender(<ChatView b={b} sessionKey={OTHER} />);
    expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull();
    expect(screen.queryByText(/goes to S/)).toBeNull();
    await send("for B");
    expect(b.send).toHaveBeenCalledOnce();
    expect((b.send as ReturnType<typeof vi.fn>).mock.calls[0][1]).toEqual([]);
    expect(answered).not.toHaveBeenCalled();
    rerender(<ChatView b={a} sessionKey={KEY} />);
    expect(screen.queryByRole("button", { name: "Remove shot.png" })).toBeNull();
    expect(screen.getByText(/goes to S/)).toBeTruthy();
  });

  it("a new chat that gets its own key keeps its draft: the tab, not the shown key, owns it", async () => {
    const a = chat();
    const { container, rerender } = render(<ChatView b={a} sessionKey="new:1" tab="new:1" />);
    await attach(container);
    rerender(<ChatView b={a} sessionKey={KEY} tab="new:1" />);
    expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeTruthy();
  });
});

describe("a dismissed ask (review L8)", () => {
  it("dropping the link also drops its pending picker: opening that chat later opens no file dialog", () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    linkShot([KEY], { shot: SHOT, label: "S" });
    requestPick([KEY]);
    dropShotLinks(new Set());
    render(<Composer running={false} queued={0} mode="default" onMode={vi.fn()} onSend={vi.fn()} onStop={vi.fn()} sessionKey={KEY} />);
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("dropping another ask's link keeps this one's pending picker", () => {
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {});
    linkShot([KEY], { shot: SHOT, label: "S" });
    linkShot(["claude/w/x"], { shot: "ffffffffffffffff", label: "X" });
    requestPick([KEY]);
    dropShotLinks(new Set([SHOT]));
    render(<Composer running={false} queued={0} mode="default" onMode={vi.fn()} onSend={vi.fn()} onStop={vi.fn()} sessionKey={KEY} />);
    expect(click).toHaveBeenCalledOnce();
    click.mockRestore();
  });
});

describe("only an image the chat accepts answers the ask (review M4)", () => {
  it("an SVG (no PNG, JPEG, GIF or WebP bytes) sent while linked does not answer it", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const { container } = render(<ChatView b={chat()} sessionKey={KEY} />);
    await attach(container, "shot.svg", "image/svg+xml", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'));
    await send();
    expect(answered).not.toHaveBeenCalled();
    expect(shotLinkOf(KEY)?.shot).toBe(SHOT);
  });
});

/** The real send path: useBridge over a fake bridge process whose output lines the test writes. */
function bridgeFake() {
  let line: (l: string) => void = () => {};
  const sent: object[] = [];
  const deps: BridgeDeps = {
    history: vi.fn(async () => ({ events: [], from: 0, earlierPrompts: 0 })),
    open: vi.fn(async (_spec: ipc.BridgeSpec, onLine: (l: string) => void) => {
      line = onLine;
      return { send: async (c: object) => void sent.push(c), kill: async () => {} };
    }),
  };
  return { deps, sent, emit: (o: object) => act(() => line(JSON.stringify(o))) };
}
const SPEC: ipc.BridgeSpec = { key: KEY, mode: "default" };
function Live({ deps }: { deps: BridgeDeps }) {
  const b = useBridge(SPEC, deps);
  return <ChatView b={b} sessionKey={KEY} />;
}
const flushed = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
async function liveChat() {
  const f = bridgeFake();
  const r = render(<Live deps={f.deps} />);
  await flushed();
  await f.emit({ bridge: "ready", key: KEY, mode: "default" });
  return { ...f, container: r.container };
}

describe("the answer waits for the bridge to put the picture through (review M4, real useBridge)", () => {
  it("the write alone answers nothing; the bridge showing the message with its image answers it once", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const f = await liveChat();
    await attach(f.container);
    await send("here");
    expect(f.sent).toHaveLength(1);
    expect(answered).not.toHaveBeenCalled();
    await f.emit({ event: { t: "turn", id: "l1", at: null } });
    await f.emit({ event: { t: "message", id: "l1", role: "user", text: "here", images: 1 } });
    await flushed();
    expect(answered.mock.calls).toEqual([[SHOT]]);
    expect(shotLinkOf(KEY)).toBeNull();
  });

  it("a send the bridge refused (its error line) does not answer it, and the link stays", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const f = await liveChat();
    await attach(f.container);
    await send();
    await f.emit({ bridge: "error", message: "that is not an image Claude can read (PNG, JPEG, GIF, WebP)" });
    await flushed();
    expect(answered).not.toHaveBeenCalled();
    expect(shotLinkOf(KEY)?.shot).toBe(SHOT);
  });

  it("a queued send answers once the bridge sends it on; one dropped by Stop does not", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const f = await liveChat();
    await f.emit({ event: { t: "turn", id: "t0", at: null } });
    await attach(f.container);
    await send();
    await f.emit({ bridge: "queued", count: 1 });
    await flushed();
    expect(answered).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    await flushed();
    await f.emit({ event: { t: "turn.end", ok: true, durationMs: 1, costUsd: null } });
    // Something else with an image later is not this send.
    await f.emit({ event: { t: "message", id: "x", role: "user", text: "", images: 1 } });
    await flushed();
    expect(answered).not.toHaveBeenCalled();
    expect(shotLinkOf(KEY)?.shot).toBe(SHOT);
  });

  it("the message the bridge showed without an image (the picture became a file reference) does not answer it", async () => {
    linkShot([KEY], { shot: SHOT, label: "S" });
    const f = await liveChat();
    await attach(f.container);
    await send();
    await f.emit({ event: { t: "message", id: "l1", role: "user", text: "@shot.png", images: 0 } });
    await flushed();
    expect(answered).not.toHaveBeenCalled();
  });
});
