import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setLangForTests, tables } from "../i18n/index.js";
import { trailing, ChildLine, SessionRow, SessionsZone, attention, branchText, childTitle, childrenFromCli, sortLabel, groupLabel, type ChildModel, type RowSession } from "./sessions.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const s = (key: string, over: Partial<RowSession> = {}): RowSession => ({ key, title: `title ${key}`, state: "idle", account: { name: "work", nearLimit: false }, branch: "main", pr: null, children: [], needsYou: false, ...over });
const batch = { onClear: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onClean: vi.fn(), onEnd: vi.fn() };
const noop = vi.fn();
const zone = (sessions: RowSession[], extra: Partial<Parameters<typeof SessionsZone>[0]> = {}) => (
  <SessionsZone sessions={sessions} activeKey={null} selection={null} openKeys={new Set()} onSelect={noop} onToggleChildren={noop} onCheck={noop} onDoneToday={noop} batch={batch} {...extra} />
);

describe("the session list in German (sessionList)", () => {
  it("every sessionList key exists in both languages with the same placeholders", () => {
    const { en, de } = tables();
    const keys = (o: Record<string, string>) => Object.keys(o).filter((k) => k.startsWith("sessionList.")).sort();
    expect(keys(en).length).toBeGreaterThan(30);
    expect(keys(de)).toEqual(keys(en));
    const ph = (v: string) => (v.match(/\{\w+\}/g) ?? []).sort();
    for (const k of keys(en)) expect(ph(de[k]!), k).toEqual(ph(en[k]!));
  });

  it("the empty zone, the head and the sort/group words speak German", () => {
    setLangForTests("de");
    render(zone([], { onStart: noop, onView: noop }));
    expect(screen.getByText(/Keine Sitzungen laufen/)).toBeTruthy();
    expect(screen.getByText("Eine starten ⌘N")).toBeTruthy();
    expect(screen.getByLabelText("Sitzungen")).toBeTruthy();
    expect(screen.getByTitle("Sortieren und gruppieren")).toBeTruthy();
    expect(screen.queryByText(/No sessions running/)).toBeNull();
    expect(sortLabel("activity")).toBe("Aktivität");
    expect(groupLabel("project")).toBe("Projekt / Ordner");
    cleanup();
    render(zone([], { loading: true }));
    expect(screen.getByLabelText("Sitzungen werden geladen")).toBeTruthy();
  });

  it("status groups, the paused group, the ended rows and 'more' speak German", () => {
    setLangForTests("de");
    const rows = [s("n", { state: "needs-you" }), ...Array.from({ length: 8 }, (_, i) => s(`i${i}`)), s("w", { state: "done", lastWeek: true }), s("o", { state: "done", older: true })];
    const paused = [s("p", { paused: { status: "paused", note: "x", launchId: "L1" } })];
    render(zone(rows, { group: "status", pausedRows: paused, onDismiss: noop }));
    expect(screen.getByText("Braucht dich")).toBeTruthy();
    expect(screen.getAllByText("Untätig").length).toBeGreaterThan(0);
    expect(screen.getByText("Pausiert")).toBeTruthy();
    expect(screen.getByText("Letzte 7 Tage")).toBeTruthy();
    expect(screen.getByText("Älter")).toBeTruthy();
    expect(screen.getByText(/weitere ›/)).toBeTruthy();
    expect(screen.getByLabelText("title p ausblenden")).toBeTruthy();
    for (const gone of ["Needs you", "Idle", "Paused", "Last 7 days", "Older"]) expect(screen.queryByText(gone)).toBeNull();
  });

  it("a row's attention, children toggle and branch words speak German", () => {
    setLangForTests("de");
    const row = s("x", { needsYou: true, pr: { number: 5, ci: "FAILURE", mergeable: "MERGEABLE" }, account: { name: "side", nearLimit: true } });
    expect(attention(row).map((a) => a.text)).toEqual(["Braucht dich", "#5 CI schlägt fehl", "side nahe am Limit"]);
    expect(branchText({ branch: null, noBranch: "none" })).toBe("kein Repo");
    const kids: ChildModel[] = [{ id: "k", label: "Explore", kind: "subagent", state: "done", source: "hook" }];
    render(<SessionRow s={s("y", { children: kids })} onSelect={noop} onToggleChildren={noop} onCheck={noop} />);
    expect(screen.getByLabelText("1 Subagent anzeigen")).toBeTruthy();
  });

  it("child provenance and tooltips speak German", () => {
    setLangForTests("de");
    const [counted] = childrenFromCli({ children: [], childCount: 3, childSource: "counted" });
    expect(childTitle(counted!)).toContain("3 Subagenten");
    expect(childTitle(counted!)).toContain("gezählt");
    expect(childTitle({ id: "a/b/c", label: "Helfer", kind: "helper", state: "done", source: "unknown" })).toContain("Beziehung unbekannt");
    render(<ChildLine c={{ id: "u", label: "Fremd", kind: "subagent", state: "done", source: "unknown" }} />);
    expect(screen.getByText("Beziehung unbekannt ⓘ")).toBeTruthy();
    expect(screen.queryByText("relation unknown ⓘ")).toBeNull();
  });

  it("English keeps today's wording", () => {
    render(zone([], { onStart: noop }));
    expect(screen.getByText(/No sessions running/)).toBeTruthy();
    expect(sortLabel("activity")).toBe("Activity");
    expect(childTitle({ id: "u", label: "x", kind: "subagent", state: "done", source: "files" })).toContain("from Claude Code's files");
  });
});

describe("the running-subagents tooltip in German", () => {
  it("the verb agrees with the count", () => {
    setLangForTests("de");
    const kid = (n: number) => ({ key: "k", title: "k", kind: "subagent", state: "working", count: n }) as never;
    const title = (n: number) => {
      const el = trailing(s("a", { children: [kid(n)] }), { second: true }) as { props: { title: string } };
      return el.props.title;
    };
    expect(title(1)).toMatch(/1 läuft$/);
    expect(title(2)).toMatch(/2 laufen$/);
  });
});
