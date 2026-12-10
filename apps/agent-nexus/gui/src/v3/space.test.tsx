// The Space page (road-to-a-memory-that-travels-with-its-owner 3.1–3.3): four tabs from `space list`, the install
// card when Agent Space is absent, one neutral row when it is not available, and one CLI call per action.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { setLangForTests, t } from "../i18n/index.js";
import type { SpaceAnswer, SpaceEntry, SpaceFailure, SpaceHand, SpaceList, SpaceShown, SpaceStatus } from "../space-bridge.js";
import { SpaceCapture, SpacePage, failureText, refusalKind, type SpaceApi } from "./space.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const ok = <T,>(value: T): SpaceAnswer<T> => ({ ok: true, value });
const entry = (over: Partial<SpaceEntry>): SpaceEntry => ({ id: "mj3k2p1qa-000001", zone: "items", kind: "note", state: "open", title: "T", updated: "2026-12-10T09:00:00.000Z", due: null, binding: null, handed: [], ...over });

const LIST: SpaceList = {
  vault: "personal",
  unreadable: 0,
  entries: [
    entry({ id: "mj3k2p1qa-000001", title: "Idea for the cache", binding: { project: "widget-app" } }),
    entry({ id: "mj3k2p1qa-000002", kind: "todo", title: "Call the bank", due: "2026-12-12" }),
    entry({ id: "mj3k2p1qa-000003", kind: "note", title: "Handed note", handed: [{ handoff: "h-0123456789ab", intent: "note", repo: "/r/app", file: "agents/tmp/space-x-note.md", at: "2026-12-10T09:00:00.000Z", state: "consumed" }, { handoff: "h-0123456789ac", intent: null, repo: null, file: null, at: null, state: "elsewhere" }] }),
    entry({ id: "mj3k2p1qa-000004", zone: "shared", kind: "knowledge", title: "Team rule", binding: { team: true } }),
  ],
};

const SHOWN: SpaceShown = { id: "mj3k2p1qa-000001", zone: "items", kind: "note", state: "open", title: "Idea for the cache", updated: null, due: null, body: "Use a write-through cache.\n", taint: "session", binding: { project: "widget-app" }, handed: [] };
const HASH = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PREVIEW: SpaceHand = { entryHash: HASH, written: false, already: false, handoff: "h-0123456789ab", entry: "mj3k2p1qa-000001", intent: "note", repo: "/r/app", file: "agents/tmp/space-mj3k2p1qa-000001-note.md", binding: { project: "widget-app" }, taint: "session", guard: { ok: true, findings: [] }, preview: "---\nspace_handoff: h-0123456789ab\n---\n# Idea for the cache\n" };

function fakeApi(over: Partial<{ status: SpaceAnswer<SpaceStatus>; list: SpaceAnswer<SpaceList> }> = {}) {
  const api = {
    status: vi.fn(async () => over.status ?? ok<SpaceStatus>({ installed: true, version: "0.1.0" })),
    list: vi.fn(async () => over.list ?? ok(LIST)),
    show: vi.fn(async (_id: string) => ok(SHOWN)),
    add: vi.fn(async (a: { kind: "note" | "todo"; title: string; body: string; taint?: "session" }) => ok(entry({ id: "mj3k2p1qa-000009", kind: a.kind, title: a.title }))),
    act: vi.fn(async (id: string, a: "done" | "drop") => ok(entry({ id, kind: "todo", title: "Call the bank", state: a === "done" ? "done" : "dropped" }))),
    hand: vi.fn(async (_id: string, _repo: string, _as: string, confirm?: { ifHash: string }) => ok<SpaceHand>(confirm ? { ...PREVIEW, written: true } : PREVIEW)),
  } satisfies SpaceApi;
  return api;
}
const calls = (api: ReturnType<typeof fakeApi>) => Object.values(api).reduce((n, f) => n + f.mock.calls.length, 0);

function page(api: SpaceApi, over: Partial<Parameters<typeof SpacePage>[0]> = {}) {
  const give = vi.fn();
  render(<SpacePage api={api} giveToSession={false} sessions={[{ key: "claude/w/s1", title: "Fix the login" }]} give={give} repos={["/r/app", "/r/shop"]} {...over} />);
  return { give };
}
const tab = (name: RegExp) => screen.getByRole("radio", { name });

describe("Space page", () => {
  it("reads status and list once on open and shows the four tabs from them", async () => {
    const api = fakeApi();
    page(api);
    await screen.findByText("Idea for the cache");
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(api.list).toHaveBeenCalledTimes(1);
    expect(tab(/Notes · 2/)).toBeTruthy();
    expect(tab(/To-dos · 1/)).toBeTruthy();
    expect(tab(/Handed · 1/)).toBeTruthy();
    expect(tab(/Shared · 1/)).toBeTruthy();
    // Notes: notes in items/ only, with their binding.
    expect(screen.getByText("Handed note")).toBeTruthy();
    expect(screen.queryByText("Call the bank")).toBeNull();
    expect(screen.queryByText("Team rule")).toBeNull();
    expect(screen.getByText(/project widget-app/)).toBeTruthy();
    fireEvent.click(tab(/To-dos/));
    expect(screen.getByText("Call the bank")).toBeTruthy();
    expect(screen.getByText(/due 2026-12-12/)).toBeTruthy();
    fireEvent.click(tab(/Handed/));
    expect(screen.getByText("Handed note")).toBeTruthy();
    expect(screen.getByText(t("space.copy.consumed"))).toBeTruthy();
    expect(screen.getByText(t("space.copy.elsewhere"))).toBeTruthy();
    fireEvent.click(tab(/Shared/));
    expect(screen.getByText("Team rule")).toBeTruthy();
    // Nothing more is read while the page stays open.
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(calls(api)).toBe(2);
  });

  it("Refresh reads again; nothing reads in the background", async () => {
    const api = fakeApi();
    page(api);
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getByRole("button", { name: t("space.refresh") }));
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    expect(api.status).toHaveBeenCalledTimes(2);
  });

  it("not installed: the install card with its copyable line and nothing else; no other call", async () => {
    const api = fakeApi({ status: ok<SpaceStatus>({ installed: false, install: "npm install -g @event4u/agent-space" }) });
    page(api);
    await screen.findByText(t("space.install.title"));
    expect(screen.getByText("npm install -g @event4u/agent-space")).toBeTruthy();
    expect(screen.getByText(t("space.install.detail"))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("space.install.copy") })).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("button", { name: t("space.capture.open") })).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
    expect(calls(api)).toBe(1);
  });

  it.each(["timeout", "failed", "not-json", "contract", "lacking"] as const)("%s: one neutral row with the reason, never a blank page", async (reason) => {
    const api = fakeApi({ status: { ok: false, error: { reason, message: "" } } });
    page(api);
    const row = await screen.findByRole("status");
    expect(row.textContent).toContain(t("space.unavailable", { reason: t(`space.reason.${reason}`) }));
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a list that fails after a good status is the same neutral row", async () => {
    const api = fakeApi({ list: { ok: false, error: { reason: "timeout", message: "" } } });
    page(api);
    expect((await screen.findByRole("status")).textContent).toContain(t("space.reason.timeout"));
  });

  it("a to-do's Done is one call and updates the row from its answer", async () => {
    const api = fakeApi();
    page(api);
    await screen.findByText("Idea for the cache");
    fireEvent.click(tab(/To-dos/));
    fireEvent.click(screen.getByRole("button", { name: t("space.act.done") }));
    await screen.findByText(t("space.state.done"));
    expect(api.act).toHaveBeenCalledWith("mj3k2p1qa-000002", "done");
    expect(calls(api)).toBe(3);
  });
});

describe("Quick capture", () => {
  it("exactly one add with the body as a value, never on argv; the new entry shows without a read", async () => {
    const api = fakeApi();
    page(api);
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.open") }));
    fireEvent.change(screen.getByLabelText(t("space.capture.titleField")), { target: { value: "Buy milk" } });
    fireEvent.change(screen.getByLabelText(t("space.capture.body")), { target: { value: "two litres" } });
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.save") }));
    await screen.findByText("Buy milk");
    expect(api.add).toHaveBeenCalledTimes(1);
    expect(api.add).toHaveBeenCalledWith({ kind: "note", title: "Buy milk", body: "two litres" });
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("Cancel makes no call; a missing title makes none either", async () => {
    const api = fakeApi();
    page(api);
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.open") }));
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.save") }));
    expect(screen.getByText(t("space.capture.needTitle"))).toBeTruthy();
    fireEvent.change(screen.getByLabelText(t("space.capture.body")), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.cancel") }));
    expect(api.add).not.toHaveBeenCalled();
    expect(calls(api)).toBe(2);
  });

  it("File in Space: prefilled from a message, tainted session, one add on Save", async () => {
    const api = fakeApi();
    const saved = vi.fn();
    render(<SpaceCapture api={api} initial={{ kind: "note", title: "Plan", body: "## Plan\nstep one", taint: "session" }} onSaved={saved} onCancel={vi.fn()} />);
    expect((screen.getByLabelText(t("space.capture.titleField")) as HTMLInputElement).value).toBe("Plan");
    expect((screen.getByLabelText(t("space.capture.body")) as HTMLTextAreaElement).value).toBe("## Plan\nstep one");
    expect(screen.getByText(t("space.capture.tainted"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.save") }));
    await waitFor(() => expect(saved).toHaveBeenCalled());
    expect(api.add).toHaveBeenCalledWith({ kind: "note", title: "Plan", body: "## Plan\nstep one", taint: "session" });
    expect(calls(api)).toBe(1);
  });

  it("a guard refusal shows its findings and keeps the form", async () => {
    const api = fakeApi();
    api.add.mockResolvedValueOnce({ ok: false, error: { reason: "refused", message: "refused by the secret guard", exit: 4, findings: [{ rule: "aws-key", kind: "key", line: 3, column: 1 }] } } as never);
    render(<SpaceCapture api={api} initial={{ kind: "todo", title: "x", body: "y" }} onSaved={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.save") }));
    expect((await screen.findByRole("alert")).textContent).toContain(t("space.finding", { kind: "key", rule: "aws-key", line: 3 }));
  });
});

describe("Give to session", () => {
  it("is hidden while the setting is off", async () => {
    page(fakeApi());
    await screen.findByText("Idea for the cache");
    expect(screen.queryByRole("button", { name: t("space.act.session") })).toBeNull();
  });

  it("on: one show, a preview with taint and binding, then the composer is filled; nothing is sent", async () => {
    const api = fakeApi();
    const { give } = page(api, { giveToSession: true });
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getAllByRole("button", { name: t("space.act.session") })[0]!);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Use a write-through cache/);
    expect(api.show).toHaveBeenCalledWith("mj3k2p1qa-000001");
    expect(within(dialog).getByText(t("space.taint.session"))).toBeTruthy();
    expect(within(dialog).getByText(t("space.binding.project", { id: "widget-app" }))).toBeTruthy();
    expect(give).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.give.confirm") }));
    expect(give).toHaveBeenCalledWith("claude/w/s1", "Idea for the cache\n\nUse a write-through cache.");
    expect(calls(api)).toBe(3);
  });

  it("cancel after the preview fills nothing", async () => {
    const api = fakeApi();
    const { give } = page(api, { giveToSession: true });
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getAllByRole("button", { name: t("space.act.session") })[0]!);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Use a write-through cache/);
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.capture.cancel") }));
    expect(give).not.toHaveBeenCalled();
  });
});

describe("Give to repo", () => {
  async function openRepo(api: ReturnType<typeof fakeApi>) {
    page(api);
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getAllByRole("button", { name: t("space.act.repo") })[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(t("space.repo.repo")), { target: { value: "/r/app" } });
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.preview") }));
    await within(dialog).findByText("agents/tmp/space-mj3k2p1qa-000001-note.md");
    return dialog;
  }

  it("preview without --confirm shows file, intent, taint and binding; Confirm runs it with --confirm", async () => {
    const api = fakeApi();
    const dialog = await openRepo(api);
    expect(api.hand).toHaveBeenCalledWith("mj3k2p1qa-000001", "/r/app", "note");
    expect(within(dialog).getByText(t("space.taint.session"))).toBeTruthy();
    expect(within(dialog).getByText(t("space.binding.project", { id: "widget-app" }))).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.confirm") }));
    await within(dialog).findByText(t("space.repo.written", { file: "agents/tmp/space-mj3k2p1qa-000001-note.md" }));
    expect(api.hand).toHaveBeenLastCalledWith("mj3k2p1qa-000001", "/r/app", "note", { ifHash: HASH });
    expect(api.hand).toHaveBeenCalledTimes(2);
  });

  it("cancel after the preview makes no second call", async () => {
    const api = fakeApi();
    const dialog = await openRepo(api);
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.capture.cancel") }));
    expect(api.hand).toHaveBeenCalledTimes(1);
  });

  it("a guard hit shows the refusal and offers no Confirm", async () => {
    const api = fakeApi();
    api.hand.mockResolvedValueOnce(ok<SpaceHand>({ ...PREVIEW, guard: { ok: false, findings: [{ rule: "aws-key", kind: "key", line: 9, column: 3 }] }, preview: "---\n<masked>\n" }));
    const dialog = await openRepo(api);
    await within(dialog).findByText(t("space.repo.guardHit"));
    expect(within(dialog).getByText(t("space.finding", { kind: "key", rule: "aws-key", line: 9 }))).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: t("space.repo.confirm") })).toBeNull();
  });

  it("already handed says so and offers no Confirm", async () => {
    const api = fakeApi();
    api.hand.mockResolvedValueOnce(ok<SpaceHand>({ ...PREVIEW, already: true }));
    const dialog = await openRepo(api);
    expect(within(dialog).getByText(t("space.repo.already", { intent: t("space.repo.intent.note") }))).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: t("space.repo.confirm") })).toBeNull();
  });

  it("a preview answer that arrives after the repository changed is dropped; Confirm waits for a fresh preview", async () => {
    const api = fakeApi();
    let late: (a: SpaceAnswer<SpaceHand>) => void = () => {};
    api.hand.mockImplementationOnce(() => new Promise((res) => (late = res)));
    page(api);
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getAllByRole("button", { name: t("space.act.repo") })[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(t("space.repo.repo")), { target: { value: "/r/app" } });
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.preview") }));
    fireEvent.change(within(dialog).getByLabelText(t("space.repo.repo")), { target: { value: "/r/shop" } });
    await act(async () => late(ok(PREVIEW)));
    expect(within(dialog).queryByText(PREVIEW.file)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: t("space.repo.confirm") })).toBeNull();
    api.hand.mockResolvedValueOnce(ok<SpaceHand>({ ...PREVIEW, repo: "/r/shop", file: "agents/tmp/space-shop-note.md" }));
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.preview") }));
    await within(dialog).findByText("agents/tmp/space-shop-note.md");
    expect(api.hand).toHaveBeenLastCalledWith("mj3k2p1qa-000001", "/r/shop", "note");
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.confirm") }));
    await waitFor(() => expect(api.hand).toHaveBeenCalledTimes(3));
    expect(api.hand).toHaveBeenLastCalledWith("mj3k2p1qa-000001", "/r/shop", "note", { ifHash: HASH });
  });

  it("Confirm carries the repository, intent and entry hash of the preview shown, never the pickers'", async () => {
    const api = fakeApi();
    const other = "fedcba9876543210".repeat(4);
    api.hand.mockResolvedValueOnce(ok<SpaceHand>({ ...PREVIEW, repo: "/private/r/app", intent: "knowledge", entryHash: other }));
    const dialog = await openRepo(api);
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.confirm") }));
    await waitFor(() => expect(api.hand).toHaveBeenCalledTimes(2));
    expect(api.hand).toHaveBeenLastCalledWith("mj3k2p1qa-000001", "/private/r/app", "knowledge", { ifHash: other });
  });

  it("a preview without an entry hash cannot be confirmed and says so", async () => {
    const api = fakeApi();
    api.hand.mockResolvedValueOnce(ok<SpaceHand>({ ...PREVIEW, entryHash: "" }));
    const dialog = await openRepo(api);
    expect(within(dialog).getByText(t("space.repo.noHash"))).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: t("space.repo.confirm") })).toBeNull();
  });

  it("exit 3 (changed since the preview): a translated message and a fresh preview on offer", async () => {
    const api = fakeApi();
    const dialog = await openRepo(api);
    api.hand.mockResolvedValueOnce({ ok: false, error: { reason: "refused", exit: 3, message: "entry mj3k2p1qa-000001 changed since it was read; nothing written" } });
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.confirm") }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain(t("space.refusal.changed"));
    expect(within(dialog).queryByText(PREVIEW.file)).toBeNull();
    expect(within(dialog).queryByRole("button", { name: t("space.repo.confirm") })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: t("space.repo.previewAgain") }));
    await within(dialog).findByText(PREVIEW.file);
    expect(api.hand).toHaveBeenLastCalledWith("mj3k2p1qa-000001", "/r/app", "note");
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).getByRole("button", { name: t("space.repo.confirm") })).toBeTruthy();
  });
});

describe("Refusals and taints in the person's language", () => {
  const refused = (exit: number, message: string): Extract<SpaceFailure, { reason: "refused" }> => ({ reason: "refused", exit, message });
  const NOT_IGNORED = "agents/tmp/space-y.md is not ignored in /r/app; add agents/tmp/ to .gitignore and run the command again";

  it("a refusal is named by its kind, never by Agent Space's English message", () => {
    expect(refusalKind(refused(3, "entry mj3k2p1qa-000001 changed since it was read; nothing written"))).toBe("changed");
    expect(refusalKind(refused(4, "refused by the secret guard"))).toBe("guard");
    expect(refusalKind(refused(2, NOT_IGNORED))).toBe("untracked");
    expect(refusalKind(refused(2, "agents/tmp/space-y.md is tracked in /r/app; hand writes only to an ignored, untracked place"))).toBe("untracked");
    expect(refusalKind(refused(1, "no entry mj3k2p1qa-000001 in vault personal"))).toBe("notFound");
    expect(refusalKind(refused(2, "something else"))).toBe("other");
    setLangForTests("de");
    for (const kind of ["changed", "guard", "untracked", "notFound", "other"] as const) expect(t(`space.refusal.${kind}`)).not.toBe(`space.refusal.${kind}`);
    expect(failureText(refused(2, NOT_IGNORED))).toBe(t("space.refusal.untracked"));
    expect(failureText(refused(2, NOT_IGNORED))).not.toContain("not ignored");
  });

  it("German: the dialog shows the translated sentence; the raw message only under a translated detail", async () => {
    setLangForTests("de");
    const api = fakeApi();
    api.add.mockResolvedValueOnce({ ok: false, error: refused(2, NOT_IGNORED) } as never);
    render(<SpaceCapture api={api} initial={{ kind: "note", title: "x", body: "y" }} onSaved={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: t("space.capture.save") }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(t("space.refusal.untracked"));
    const details = alert.querySelector("details")!;
    expect(details.querySelector("summary")!.textContent).toBe(t("space.refusal.detail"));
    expect(details.textContent).toContain(NOT_IGNORED);
    expect(alert.textContent!.replace(details.textContent!, "")).not.toContain("not ignored");
  });

  it("German: taint agent (written by an agent through MCP) reads as a translated label, never the raw value", async () => {
    setLangForTests("de");
    const api = fakeApi();
    api.show.mockResolvedValueOnce(ok({ ...SHOWN, taint: "agent" }));
    page(api, { giveToSession: true });
    await screen.findByText("Idea for the cache");
    fireEvent.click(screen.getAllByRole("button", { name: t("space.act.session") })[0]!);
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(t("space.taint.agent"));
    expect(t("space.taint.agent")).not.toBe("space.taint.agent");
    expect(within(dialog).queryByText("agent")).toBeNull();
  });
});
