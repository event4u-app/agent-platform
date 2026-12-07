/**
 * The tree's place in the window (road-to-a-project-tree-that-keeps-its-references R15, R2, 1.3, 1.5):
 * its own left-stripe button and ⌘E, the left slot showing Sessions or Files, the same fixed width,
 * a file opening in the main tab without changing the scope, and New session here on the start path.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { FilesNav } from "./files-tree.js";
import { V3Window, type V3Slots } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";

installMemoryStorage();
afterEach(cleanup);

function open(over: Partial<V3Slots> = {}) {
  const navs: FilesNav[] = [];
  const views: { root: string; path: string }[] = [];
  const act = vi.fn();
  const d = data();
  d.bar = () => ({ key: "s1", hosted: true, chatAvailable: false, view: "terminal", account: { name: "work", color: "teal", fiveH: 94, protect: 98 }, model: "Opus", thinking: "high", contextPct: 40, place: { cwd: "/code/app", project: "app", projectRoot: "/code/app", branch: "main" } });
  const s: V3Slots = {
    ...slots,
    files: (nav) => (navs.push(nav), <aside aria-label="Files" className="w-[300px]" data-scope={nav.scope.kind} />),
    fileView: (ref) => (views.push(ref), <p>{`viewing ${ref.path}`}</p>),
    ...over,
  };
  render(<V3Window data={d} slots={s} act={act} platform="mac" />);
  return { act, navs, views, last: () => navs[navs.length - 1]! };
}
const FILES_BUTTON = /^Files\s+⌘E$/;
const SESSIONS_BUTTON = /^Sessions\s+⌘B$/;
const sessionsWindow = () => screen.queryByRole("complementary", { name: "Sessions window" });
const filesWindow = () => screen.queryByRole("complementary", { name: "Files" });

describe("R15: a left tool window exactly like Sessions", () => {
  it("its own stripe button shows it in the left slot instead of Sessions; a second click hides it", () => {
    open();
    expect(sessionsWindow()).toBeTruthy();
    expect(filesWindow()).toBeNull();
    const button = screen.getByRole("button", { name: FILES_BUTTON });
    fireEvent.click(button);
    expect(filesWindow()).toBeTruthy();
    expect(sessionsWindow()).toBeNull();
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: SESSIONS_BUTTON }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(filesWindow()).toBeNull();
    expect(sessionsWindow()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: SESSIONS_BUTTON }));
    expect(sessionsWindow()).toBeTruthy();
  });

  it("⌘E shows and hides it beside ⌘B; ⌘B brings Sessions back into the slot", () => {
    open();
    act(() => void fireEvent.keyDown(window, { key: "e", metaKey: true }));
    expect(filesWindow()).toBeTruthy();
    act(() => void fireEvent.keyDown(window, { key: "b", metaKey: true }));
    expect(sessionsWindow()).toBeTruthy();
    expect(filesWindow()).toBeNull();
    act(() => void fireEvent.keyDown(window, { key: "e", metaKey: true }));
    act(() => void fireEvent.keyDown(window, { key: "e", metaKey: true }));
    expect(filesWindow()).toBeNull();
  });

  it("the same fixed width as the Sessions window, and no handle to drag", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: FILES_BUTTON }));
    expect(filesWindow()!.className).toContain("w-[300px]");
    expect(document.querySelector("[role=separator][aria-orientation=vertical]")).toBeNull();
  });

  it("without the slot there is no Files button and ⌘E does nothing", () => {
    open({ files: undefined });
    expect(screen.queryByRole("button", { name: FILES_BUTTON })).toBeNull();
    act(() => void fireEvent.keyDown(window, { key: "e", metaKey: true }));
    expect(sessionsWindow()).toBeTruthy();
  });

  it("it is a tool window: no page menu on a right click", () => {
    open();
    fireEvent.contextMenu(screen.getByRole("button", { name: FILES_BUTTON }));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("R2 scope, 1.3 viewer, 1.5 New session here", () => {
  it("a session tab puts it on the session's checkout; a file opened from the tree keeps that; another page moves it to the project", () => {
    const w = open();
    // The window opens on the first live session (its tab), so the tree starts on that session's checkout.
    fireEvent.click(screen.getByRole("button", { name: FILES_BUTTON }));
    expect(w.last().scope).toEqual({ kind: "session", key: "s1", title: "Event store", cwd: "/code/app" });
    expect(w.last().folders).toEqual(["/code/app"]);
    act(() => w.last().openFile("/code/app", "src/a.ts"));
    expect(screen.getByText("viewing src/a.ts")).toBeTruthy();
    expect(w.views.at(-1)).toEqual({ root: "/code/app", path: "src/a.ts" });
    expect(screen.getByRole("tab", { name: /a\.ts/ })).toBeTruthy();
    expect(w.last().scope.kind).toBe("session");
    // The chip's switch goes to the project and stays there while the file is in front.
    act(() => w.last().onScope!("project"));
    expect(w.last().scope).toEqual({ kind: "project" });
    act(() => w.last().onScope!("session"));
    expect(w.last().scope.kind).toBe("session");
    // Another page: the project's main checkouts; the chip still leads back to the last session.
    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    expect(w.last().scope).toEqual({ kind: "project" });
    act(() => w.last().onScope!("session"));
    expect(w.last().scope).toEqual({ kind: "session", key: "s1", title: "Event store", cwd: "/code/app" });
  });

  it("New session here opens the start dialog on that folder through the usual start draft", () => {
    const w = open();
    fireEvent.click(screen.getByRole("button", { name: FILES_BUTTON }));
    act(() => w.last().newSessionHere("/code/app/src"));
    expect(w.act).toHaveBeenCalledWith({ type: "start-draft", plan: expect.objectContaining({ folder: "/code/app/src", gitState: null }) });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});
