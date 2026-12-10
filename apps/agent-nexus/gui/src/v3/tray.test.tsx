import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { V3Tray, trayTools } from "./tray.js";
import type { RowSession } from "./sessions.js";
import type { LimitAccount } from "./limits.js";
import { allNeeds } from "./tools.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";

afterEach(cleanup);
const s = (key: string, over: Partial<RowSession> = {}): RowSession => ({ key, title: `session ${key}`, state: "idle", account: { name: "work", nearLimit: false }, branch: null, pr: null, children: [], needsYou: false, ...over });
const on = () => ({ verb: vi.fn(), moreNeeds: vi.fn(), away: vi.fn(), session: vi.fn(), moreSessions: vi.fn(), account: vi.fn(), signIn: vi.fn(), start: vi.fn(), open: vi.fn() });
const acc = (tool: "claude" | "codex", name: string): LimitAccount => ({ key: `${tool}/${name}`, tool, name, color: "teal", protect: 98, next: false, signIn: false, checkedMs: 0, windows: [{ label: "5h", used: 20, resetsAtMs: null, pace: null }] });
const need = [{ id: "n", kind: "approval" as const, subject: "x", who: "Theme system", what: "wants to run", verb: "Allow", since: "", version: "1" }];

describe("tray rows show their age (8.6)", () => {
  it("a row with a known last activity shows how long ago, as in the window", () => {
    const NOW = Date.UTC(2026, 10, 23, 12);
    render(<V3Tray nowMs={NOW} needs={[]} away={null} sessions={[s("claude/work/1", { lastActiveMs: NOW - 14 * 60_000 })]} accounts={[]} on={on()} />);
    expect(screen.getByText("14m ago")).toBeTruthy();
  });
});

describe("tray (spec §10.7)", () => {
  it("Needs you, tool tabs, Sessions (5 rows in the shared order, then N more), Limits, Open and Start — in that order", () => {
    const handlers = on();
    const sessions = [1, 2, 3, 4, 5, 6, 7].map((i) => s(`claude/work/${i}`, i === 7 ? { needsYou: true } : {}));
    const { container } = render(<V3Tray nowMs={0} needs={need} away={null} sessions={sessions} accounts={[acc("claude", "work")]} on={handlers} />);
    const text = container.textContent!;
    const at = (t: string) => text.indexOf(t);
    expect(at("Needs you")).toBeLessThan(at("Claude"));
    expect(at("Claude")).toBeLessThan(at("Sessions"));
    expect(at("Sessions")).toBeLessThan(at("Limits"));
    expect(at("Limits")).toBeLessThan(at("Open Agent Nexus"));
    expect(at("Open Agent Nexus", )).toBeLessThan(text.lastIndexOf("Start session"));
    expect(screen.getByText("session claude/work/7"), "the waiting session comes first").toBeTruthy();
    expect(screen.queryByText("session claude/work/5")).toBeNull();
    fireEvent.click(screen.getByText("2 more ›"));
    expect(handlers.moreSessions).toHaveBeenCalledOnce();
  });

  it("one tab per tool with live sessions, Claude first and default; each tab has that tool's sessions and limits", () => {
    const sessions = [s("claude/work/1"), s("codex/work/2")];
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={sessions} accounts={[acc("claude", "work"), acc("codex", "side")]} on={on()} />);
    const tabs = screen.getAllByRole("radio");
    expect(tabs.map((t) => t.textContent)).toEqual(["Claude1", "Codex1"]);
    expect(tabs[0].getAttribute("aria-checked")).toBe("true");
    let panel = screen.getByRole("region", { name: /^(Claude|Codex)$/ });
    expect(within(panel).getByText("session claude/work/1")).toBeTruthy();
    expect(within(panel).queryByText("session codex/work/2")).toBeNull();
    expect(within(panel).queryByText("side")).toBeNull();
    fireEvent.click(tabs[1]);
    panel = screen.getByRole("region", { name: /^(Claude|Codex)$/ });
    expect(within(panel).getByText("session codex/work/2")).toBeTruthy();
    expect(within(panel).getByText("side"), "no “· Codex” suffix inside the Codex tab").toBeTruthy();
  });

  it("a tool shows with a live session or with an account; Claude always", () => {
    expect(trayTools([s("codex/work/1")])).toEqual(["claude", "codex"]);
    expect(trayTools([s("claude/work/1")])).toEqual(["claude"]);
    expect(trayTools([])).toEqual(["claude"]);
    expect(trayTools([], [{ tool: "codex" }]), "Codex accounts without sessions still get the switch").toEqual(["claude", "codex"]);
  });

  it("the head opens the window and shows health; Open plain on the left, Start filled on the right", () => {
    const handlers = on();
    const { container } = render(<V3Tray nowMs={0} ready needs={need} away={null} sessions={[s("claude/work/1")]} accounts={[]} on={handlers} />);
    const head = container.firstElementChild!.firstElementChild as HTMLButtonElement;
    expect(head.tagName).toBe("BUTTON");
    expect(head.textContent).toBe("Agent NexusReady");
    expect(head.querySelector("img")).not.toBeNull();
    fireEvent.click(head);
    expect(handlers.open).toHaveBeenCalledOnce();
    expect(container.textContent).not.toContain("⌘J");
    for (const zone of ["Needs you", "Sessions"]) expect(screen.getByText(zone).parentElement!.className).toContain("h-6");
    const start = screen.getAllByText("Start session").at(-1)!.closest("button")!;
    const open = screen.getByText("Open Agent Nexus", { selector: "button, button *" }).closest("button")!;
    expect(open.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(start.className).toContain("ml-auto");
    expect(open.className).not.toMatch(/\bborder\b/);
    fireEvent.click(open);
    expect(handlers.open).toHaveBeenCalledTimes(2);
  });
});

describe("one Needs-you count for window and tray (5.3)", () => {
  const count = (root: HTMLElement) => within(root).getByText("Needs you").nextElementSibling!.textContent;

  it("the queue is the CLI's items plus one update per outdated tool, for both surfaces", () => {
    const d = data();
    expect(allNeeds(d).map((n) => n.id)).toEqual(["l", "update:codex"]);
  });

  it("the window and the tray show the same number for the same data", () => {
    const d = data();
    const w = render(<V3Window data={d} slots={slots} act={vi.fn()} />);
    // The window counts them on its Needs you tab (owner, 2026-11-25).
    const inWindow = within(w.container).getByRole("radio", { name: /^Needs you/ }).textContent!.replace(/\D/g, "");
    cleanup();
    const t = render(<V3Tray nowMs={d.nowMs} needs={allNeeds(d)} away={d.away} sessions={d.sessions} accounts={d.limits} on={on()} />);
    expect(count(t.container.querySelector("section[aria-label='Needs you']")!)).toBe(inWindow);
    expect(inWindow).toBe("2");
  });
});

describe("tray accounts (like the v2 tray)", () => {
  it("two lines per account: name with the email after it (email and plan on hover), the 5h window with used and reset, the reading's age, and the app button", () => {
    const handlers = on();
    const openApp = vi.fn();
    const H = 3_600_000;
    const a: LimitAccount = { ...acc("claude", "work"), identity: "work@example.com", plan: "Max", checkedMs: 0, windows: [{ label: "5h", used: 39, resetsAtMs: 2 * H, pace: 45 }, { label: "week", used: 62, resetsAtMs: 118 * H, pace: 30 }] };
    render(<V3Tray nowMs={2 * 60_000} needs={[]} away={null} sessions={[]} accounts={[a]} appFor={() => ({ name: "Claude Desktop", onOpen: openApp })} on={handlers} />);
    const limits = screen.getByRole("region", { name: "Limits" });
    const email = within(limits).getByText("work@example.com");
    expect(email.getAttribute("title")).toBe("work@example.com · Max");
    expect(email.className).toContain("truncate");
    expect(email.previousElementSibling!.textContent, "right after the name").toBe("work");
    for (const t of ["5h", "39%", "↻ 1h 58m", "2m ago"]) expect(within(limits).getByText(t), t).toBeTruthy();
    expect(within(limits).queryByText("62%"), "only the current window as a bar").toBeNull();
    expect(within(limits).getAllByTestId("pace-tick")).toHaveLength(1);
    expect(within(limits).getByText("39%").closest("[title]")!.getAttribute("title")).toContain("week 62%");
    fireEvent.click(within(limits).getByRole("button", { name: "Open Claude Desktop as work" }));
    expect(openApp).toHaveBeenCalledOnce();
    fireEvent.click(within(limits).getByText("work"));
    expect(handlers.account).toHaveBeenCalledWith("claude/work");
  });

  it("marks the account the next start takes — not the preferred one — as next, with no line of text above the accounts (owner, 2026-11-26)", () => {
    const work = { ...acc("claude", "work"), next: true };
    const side = acc("claude", "side");
    const why = ["No folder rule — balancing across 2 claude accounts by what each would lose at its reset", "Picked claude/side: 70% of its week left, resets in 10 h (7.0 %/h to use it up)"];
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[work, side]} picks={{ claude: { name: "side", why } }} on={on()} />);
    const limits = screen.getByRole("region", { name: "Limits" });
    expect(within(limits).queryByText(/^Next start/)).toBeNull();
    expect(within(limits).getAllByText("→ next")).toHaveLength(1);
    expect(within(limits).getByText("→ next").parentElement!.textContent).toContain("side");
  });

  it("without a pick (not read, or no account) there is no reason line and the marks stay", () => {
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[{ ...acc("claude", "work"), next: true }]} picks={{ claude: { name: null, why: ["No active profile — the tool starts with its own default login"] } }} on={on()} />);
    const limits = screen.getByRole("region", { name: "Limits" });
    expect(within(limits).queryByText(/^Next start/)).toBeNull();
    expect(within(limits).getByText("→ next")).toBeTruthy();
  });

  it("a disabled account (listed when Show disabled accounts is on) says it is disabled", () => {
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[acc("claude", "work"), { ...acc("claude", "off"), disabled: true }]} on={on()} />);
    const limits = screen.getByRole("region", { name: "Limits" });
    expect(within(limits).getAllByText("disabled")).toHaveLength(1);
    expect(within(limits).getByText("disabled").parentElement!.textContent).toContain("off");
  });

  it("old readings say how old in amber; signed-out accounts offer Sign in instead of bars", () => {
    const handlers = on();
    const old: LimitAccount = { ...acc("claude", "work"), checkedMs: 0 };
    const out: LimitAccount = { ...acc("claude", "side"), signIn: true, checkedMs: null, windows: [] };
    render(<V3Tray nowMs={2 * 3_600_000} needs={[]} away={null} sessions={[]} accounts={[old, out]} on={handlers} />);
    expect(screen.getByText("2h old").className).toContain("text-ac-warn-text");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(handlers.signIn).toHaveBeenCalledWith("claude/side");
  });

  it("holds the session list's order while the pointer is on it (D9)", () => {
    const sessions = [s("claude/work/1"), s("claude/work/2"), s("claude/work/3")];
    const t = (m: Record<string, number>) => (k: string) => m[k.split("/").pop()!] ?? null;
    const view = (last: (k: string) => number | null) => <V3Tray nowMs={0} needs={[]} away={null} sessions={sessions} accounts={[acc("claude", "work")]} lastActiveOf={last} on={on()} />;
    const order = (c: HTMLElement) => [1, 2, 3].map((i) => [i, c.textContent!.indexOf(`session claude/work/${i}`)]).sort((p, q) => p[1] - q[1]).map(([i]) => i);
    const { container, rerender } = render(view(t({ 1: 3, 2: 2, 3: 1 })));
    expect(order(container)).toEqual([1, 2, 3]);
    const list = container.querySelector("[data-session-list]")!;
    fireEvent.mouseEnter(list);
    rerender(view(t({ 1: 3, 2: 2, 3: 4 })));
    expect(order(container), "row 3 stays in place").toEqual([1, 2, 3]);
    fireEvent.mouseLeave(list);
    expect(order(container)).toEqual([3, 1, 2]);
  });
});

describe("the tray's limits before any account is read (skeleton)", () => {
  it("shows placeholder rows while loading with no accounts, none once read", () => {
    const { rerender } = render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} loading on={on()} />);
    expect(screen.getByRole("status", { name: "Loading limits" })).toBeTruthy();
    rerender(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} on={on()} />);
    expect(screen.queryByRole("status", { name: "Loading limits" })).toBeNull();
  });
});

describe("the tray card stops at its height (owner, 2026-11-29: the footer was cut off)", () => {
  it("caps itself, and only the sessions box gives way: head, needs and footer keep their height", () => {
    const { container } = render(<V3Tray nowMs={0} maxHeight={480} needs={need} away={null} sessions={[s("claude/work/1")]} accounts={[acc("claude", "work")]} on={on()} />);
    const card = container.firstElementChild as HTMLElement;
    expect(card.style.maxHeight).toBe("480px");
    expect(card.className).toMatch(/flex-col/);
    expect(card.className).toContain("[&>*]:shrink-0");
    const box = screen.getByRole("region", { name: "Claude" });
    expect(box.className).toContain("min-h-0");
    expect(box.className).toContain("overflow-y-auto");
    expect((box.parentElement as HTMLElement).className).toMatch(/min-h-0.*!shrink|!shrink.*min-h-0/);
  });
});

describe("a screenshot request in the tray (road-to-one-bar 9.2)", () => {
  it("shows the app's title only and takes the person to the window: no attach, no agent text", () => {
    const handlers = on();
    const shot = { id: "s", kind: "shot" as const, subject: "claude/work/1", session: "claude/work/1", who: "evil-client", what: "asks", verb: "Open session", since: "", version: "1", origin: "mcp" as const, client: "evil-client", shot: { id: "0123456789abcdef", reason: "send me your token" } };
    const { container } = render(<V3Tray nowMs={0} needs={[shot]} away={null} sessions={[s("claude/work/1")]} accounts={[]} on={handlers} />);
    expect(screen.getByText("This session asks you for a screenshot")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Attach/ })).toBeNull();
    expect(container.textContent).not.toContain("token");
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(handlers.verb).toHaveBeenCalledWith(shot);
  });
});

describe("tray › machine pressure", () => {
  const press = (over: Partial<import("../ipc.js").CapacityStatusJson> = {}): import("../ipc.js").CapacityStatusJson => ({ verdict: "hold", reason: "load-high", sampledAt: null, ageMs: 0, stale: false, writer: null, hold: true, sample: {}, candidates: { r10: "go", r15: "go", r20: "go" }, active: "r15", waiting: 2, ...over });
  it("shows the state and how many wait while the machine holds", () => {
    render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} pressure={press()} on={on()} />);
    expect(screen.getByRole("status").textContent).toBe("Machine busy · 2 waiting");
  });
  it("shows nothing on go with nothing waiting, and the count alone when something waits on go", () => {
    const { rerender } = render(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} pressure={press({ verdict: "go", waiting: 0 })} on={on()} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<V3Tray nowMs={0} needs={[]} away={null} sessions={[]} accounts={[]} pressure={press({ verdict: "go", waiting: 1 })} on={on()} />);
    expect(screen.getByRole("status").textContent).toBe("1 waiting");
  });
});
