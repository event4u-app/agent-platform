import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const shellOpen = vi.fn(async (_url: string) => {});
vi.mock("@tauri-apps/plugin-shell", () => ({ open: (u: string) => shellOpen(u) }));
const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => (cmd === "browsers_list" ? [{ id: "com.google.Chrome", name: "Google Chrome" }, { id: "org.mozilla.firefox", name: "Firefox" }] : undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { setLangForTests, t } from "../../i18n/index.js";
import { linkMenu, LinkScope, type LinkMenuHandlers } from "./link-menu.js";
import { LinkedText, Markdown } from "./Markdown.js";

afterEach(() => {
  cleanup();
  shellOpen.mockClear();
  invoke.mockClear();
  setLangForTests("en");
});

const handlers = (): LinkMenuHandlers & Record<string, ReturnType<typeof vi.fn>> => ({ copy: vi.fn(), open: vi.fn(), openWith: vi.fn(), investigate: vi.fn(), openSub: vi.fn() });

describe("linkMenu — the entries (pure)", () => {
  it("copy, open, open with ▸, then investigate; each row calls its own handler", () => {
    const on = handlers();
    const m = linkMenu({ browsers: [], investigate: true, subOpen: false }, on);
    expect(m.main.map((i) => i.id ?? (i.divider ? "—" : "?"))).toEqual(["copy", "open", "with", "—", "investigate"]);
    expect(m.main.map((i) => i.label).filter(Boolean)).toEqual([t("ui.link.copy"), t("ui.link.open"), t("ui.link.openWith"), t("ui.link.investigate")]);
    expect(m.main.find((i) => i.id === "with")!.sub).toBe(true);
    for (const id of ["copy", "open", "investigate"] as const) m.main.find((i) => i.id === id)!.onClick!();
    expect(on.copy).toHaveBeenCalledOnce();
    expect(on.open).toHaveBeenCalledOnce();
    expect(on.investigate).toHaveBeenCalledOnce();
  });

  it("the submenu lists the installed browsers and opens the link with the one picked", () => {
    const on = handlers();
    const m = linkMenu({ browsers: [{ id: "a", name: "Arc" }, { id: "f", name: "Firefox" }], investigate: true, subOpen: true }, on);
    expect(m.sub.map((i) => i.label)).toEqual(["Arc", "Firefox"]);
    m.sub[1]!.onClick!();
    expect(on.openWith).toHaveBeenCalledWith("f");
  });

  it("no browsers found, still reading, or the read failed: one disabled row that says so", () => {
    for (const [browsers, key] of [[[], "ui.link.noBrowsers"], ["loading", "ui.link.browsersLoading"], ["failed", "ui.link.noBrowsers"]] as const) {
      const m = linkMenu({ browsers, investigate: true, subOpen: true }, handlers());
      expect(m.sub).toHaveLength(1);
      expect(m.sub[0]!.label).toBe(t(key));
      expect(m.sub[0]!.disabled).toBe(true);
    }
  });

  it("investigate is off, with the reason, where the link is not in a session", () => {
    const m = linkMenu({ browsers: [], investigate: false, subOpen: false }, handlers());
    const row = m.main.find((i) => i.id === "investigate")!;
    expect(row.disabled).toBe(true);
    expect(row.why).toBe(t("ui.link.investigateUnavailable"));
  });

  it("speaks German", () => {
    setLangForTests("de");
    const m = linkMenu({ browsers: [], investigate: true, subOpen: true }, handlers());
    expect(m.main[0]!.label).toBe("Link kopieren");
    expect(m.sub[0]!.label).toBe("Keine Browser gefunden");
  });
});

describe("a link in the chat", () => {
  it("a click opens it in the default browser and never navigates the webview", async () => {
    const { container } = render(<Markdown source="See [docs](https://example.com/a_b)." />);
    const a = container.querySelector("a")!;
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => void a.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    expect(shellOpen).toHaveBeenCalledWith("https://example.com/a_b");
    expect(a.getAttribute("title")).toBe(`https://example.com/a_b\n${t("ui.link.tip")}`);
  });

  it("right-click opens the menu: copy, open, open with the installed browsers, investigate in this session's folder", async () => {
    const writeText = vi.fn(async (_t: string) => {});
    Object.assign(navigator, { clipboard: { writeText } });
    const investigate = vi.fn();
    const { container } = render(
      <LinkScope investigate={investigate}>
        <LinkScope sessionKey="claude/work/abc">
          <Markdown source="Read https://example.com/x now" />
        </LinkScope>
      </LinkScope>,
    );
    const a = container.querySelector("a")!;
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 });
    await act(async () => void a.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    const menu = screen.getByRole("menu", { name: t("ui.link.menu") });
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual([t("ui.link.copy"), t("ui.link.open"), t("ui.link.openWith"), t("ui.link.investigate")]);

    // Open with ▸: the browsers the app found.
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: t("ui.link.openWith") })));
    expect(invoke).toHaveBeenCalledWith("browsers_list", undefined);
    const sub = await screen.findByRole("menu", { name: t("ui.link.openWith") });
    expect([...sub.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent)).toEqual(["Google Chrome", "Firefox"]);
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: "Firefox" })));
    expect(invoke).toHaveBeenCalledWith("browser_open", { id: "org.mozilla.firefox", url: "https://example.com/x" });
    expect(screen.queryByRole("menu")).toBeNull();

    // Copy.
    await act(async () => void a.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: t("ui.link.copy") })));
    expect(writeText).toHaveBeenCalledWith("https://example.com/x");

    // Investigate: the link and the session it was shown in.
    await act(async () => void a.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    await act(async () => void fireEvent.click(screen.getByRole("menuitem", { name: t("ui.link.investigate") })));
    expect(investigate).toHaveBeenCalledWith("https://example.com/x", "claude/work/abc");
  });

  it("a user message's bare URLs are links too; the rest stays text", () => {
    const { container } = render(<LinkedText text={"look: https://a.b/c. and javascript:alert(1)"} />);
    expect([...container.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["https://a.b/c"]);
    expect(container.textContent).toBe("look: https://a.b/c. and javascript:alert(1)");
  });
});
