/** The environment card on the project, the tree and the session's status bar (road-to-environments-started-from-nexus 2.1). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import type { EnvironmentAnswer, EnvironmentCollisions, EnvironmentCollisionsAnswer, ProjectJson, WorktreesJson } from "../ipc.js";
import { setLangForTests, t } from "../i18n/index.js";
import { EnvironmentsProvider, type EnvironmentsIo } from "./adapter/environments.js";
import { ProjectsSlot, type ProjectsIo, type ProjectsNav } from "./adapter/projects.js";
import { EnvironmentCards } from "./environment-cards.js";
import { EnvironmentChip } from "./environment-chip.js";
import { StatusBar } from "./workbench.js";
import { WorktreesPage } from "./worktrees.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const record = (id: string, dir: string, state = "ready") => ({
  schema: 1,
  id,
  project: "shop",
  tree: id,
  slot: 1,
  port: 47101,
  composeProject: `ae-${id}`,
  manifest: "/w/shop/environment.yml",
  url: `http://${id}.localhost:47101`,
  state,
  reason: null,
  trees: { shop: { dir, source: "tree" } },
  clocks: { lifetime: { value: "8h", source: "built-in", deadline: "2099-12-12T18:00:00.000Z" }, retention: { value: "7d", source: "built-in", deadline: null }, share: { value: "2h", source: "built-in", deadline: null } },
  databases: [],
  secretKeys: [],
  links: [],
  switches: {},
  bind: { address: "127.0.0.1", shared: false },
  op: null,
  created: "2026-12-12T10:00:00.000Z",
  updated: "2026-12-12T10:00:00.000Z",
});

const ok = (envs: unknown[]): EnvironmentAnswer => ({ ok: true, value: { contract: 1, environments: envs, warnings: [] } });

function fakeIo(answer: EnvironmentAnswer): EnvironmentsIo & { calls: string[][] } {
  const calls: string[][] = [];
  const done: EnvironmentAnswer = { ok: true, value: { contract: 1 } };
  return {
    calls,
    status: vi.fn(async () => answer),
    start: vi.fn(async (id: string) => (calls.push(["start", id]), done)),
    stop: vi.fn(async (id: string) => (calls.push(["stop", id]), done)),
    extend: vi.fn(async (id: string, by: string) => (calls.push(["extend", id, by]), done)),
    park: vi.fn(async (id: string) => (calls.push(["park", id]), done)),
    plan: vi.fn(async (place: unknown) => (calls.push(["plan", JSON.stringify(place)]), PLAN)),
    up: vi.fn(async (place: unknown, forValue: string, switches: unknown) => (calls.push(["up", JSON.stringify(place), forValue, JSON.stringify(switches)]), done)),
  };
}

const PLAN: EnvironmentAnswer = { ok: true, value: { contract: 1, plan: { clocks: { lifetime: { value: "8h", source: "setting" } }, switches: [{ name: "gps", kind: "switch", value: "off" }] } } };

async function within_(io: EnvironmentsIo, ui: ReactNode, openUrl = vi.fn()) {
  render(
    <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={openUrl} visible={() => true}>
      {ui}
    </EnvironmentsProvider>,
  );
  await act(async () => {});
  return openUrl;
}

const A = record("shop-a", "/w/shop/trees/a");

const STATEMENTS = {
  sources: { repositories: [{ repository: "shop", path: "/w/shop/trees/a", origin: "tree", head: "a1b2c3d4e5f6", dirty: false, role: "required" }], mounts: [], builds: [], plannedAt: "2026-12-12T10:00:00.000Z" },
  reachable: { ok: true, at: "2026-12-12T10:00:00.000Z", detail: "every link and the gateway answered" },
  verified: { ok: false, at: "2026-12-12T10:00:00.000Z", checks: [{ path: "/api/health", required: true, ok: false, status: 404, detail: "404" }], detail: "failed: /api/health (404)" },
};

describe("EnvironmentCards", () => {
  it("says the three statements compactly on the project's card, the failing check in its line, no list (road-to-an-environment-that-says-what-it-runs 2.4)", async () => {
    const said = { ...A, state: "degraded", ...STATEMENTS };
    const io = fakeIo({ ok: true, value: { contract: 2, environments: [said], warnings: [] } });
    await within_(io, <EnvironmentCards envs={[said as never]} />);
    expect(screen.getByTestId("env-sources").textContent).toBe("Sourcesshop: this tree at a1b2c3d");
    expect(screen.getByTestId("env-reachable").textContent).toBe("ReachableYes");
    expect(screen.getByTestId("env-verified").textContent).toBe("VerifiedNo — /api/health: 404");
    expect(screen.queryByTestId("env-failed-check")).toBeNull();
  });

  it("says not checked for a manifest without checks, and nothing for a record of contract 1", async () => {
    const unchecked = { ...A, ...STATEMENTS, verified: null };
    await within_(fakeIo(ok([unchecked, record("shop-b", "/w/shop/trees/b")])), <EnvironmentCards envs={[unchecked as never, record("shop-b", "/w/shop/trees/b") as never]} />);
    const [first, second] = screen.getAllByRole("region");
    expect(within(first!).getByTestId("env-verified").textContent).toBe("VerifiedNot checked: the project names no checks");
    expect(within(second!).queryByTestId("env-statements")).toBeNull();
  });

  it("draws one card per environment and runs its actions through the provider's io", async () => {
    const io = fakeIo(ok([A, record("shop-b", "/w/shop/trees/b", "stopped")]));
    const open = await within_(io, <EnvironmentCards envs={[A as never, record("shop-b", "/w/shop/trees/b", "stopped") as never]} />);
    expect(screen.getAllByRole("region")).toHaveLength(2);
    expect(screen.getAllByTestId("env-state").map((e) => e.getAttribute("data-state"))).toEqual(["ready", "stopped"]);
    fireEvent.click(screen.getAllByRole("button", { name: "Stop" })[0]!);
    await act(async () => {});
    expect(io.calls).toContainEqual(["stop", "shop-a"]);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(open).toHaveBeenCalledWith(A.url);
  });
});

describe("EnvironmentCards, parts, switches and logs (2.1)", () => {
  const withSwitch = { ...A, switches: { gps: "off", frontend: "built" } };
  const detail = (services: { service: string; state: string; health: string | null }[], switchValues: Record<string, string[]> | null = { gps: ["on", "off"], frontend: ["built", "watch", "off"] }): EnvironmentAnswer => ({
    ok: true,
    value: { contract: 1, environment: { ...withSwitch, services, switchValues } },
  });
  const web = [{ service: "web", state: "running", health: "healthy" }];
  function rich(over: Partial<EnvironmentsIo> = {}) {
    const io = fakeIo(ok([withSwitch])) as EnvironmentsIo & { calls: string[][] };
    io.statusOne = vi.fn(async (id: string) => (io.calls.push(["one", id]), detail(web)));
    io.switch = vi.fn(async (id: string, name: string, value: string) => (io.calls.push(["switch", id, name, value]), { ok: true, value: { contract: 1 } } as EnvironmentAnswer));
    io.logs = vi.fn(async (id: string, tail: number, service?: string) => (io.calls.push(["logs", id, String(tail), service ?? ""]), { ok: true, value: { contract: 1, env: id, service: service ?? null, logs: "line one\nline two" } } as EnvironmentAnswer));
    Object.assign(io, over);
    return io;
  }

  it("reads the state per part once when the card shows, merges it onto the shared record, and again after an action of that environment", async () => {
    const io = rich();
    await within_(io, <EnvironmentCards envs={[withSwitch as never]} />);
    expect(io.calls.filter((c) => c[0] === "one")).toEqual([["one", "shop-a"]]);
    expect(screen.getByText("running · healthy")).toBeTruthy();
    expect(io.status).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => {});
    expect(io.calls.filter((c) => c[0] === "one")).toHaveLength(2);
  });

  it("reads the parts again when the shared reading shows a new state, never on a reading that changed nothing", async () => {
    const io = rich();
    const ui = (env: unknown) => (
      <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentCards envs={[env as never]} />
      </EnvironmentsProvider>
    );
    const { rerender } = render(ui({ ...withSwitch, state: "starting" }));
    await act(async () => {});
    expect(io.calls.filter((c) => c[0] === "one")).toHaveLength(1);
    rerender(ui({ ...withSwitch, state: "starting", updated: "2026-12-12T10:00:30.000Z" }));
    await act(async () => {});
    expect(io.calls.filter((c) => c[0] === "one")).toHaveLength(1);
    rerender(ui({ ...withSwitch, state: "ready" }));
    await act(async () => {});
    expect(io.calls.filter((c) => c[0] === "one")).toHaveLength(2);
  });

  it("offers the values the answer names for a switch and sets it, then reads again", async () => {
    const io = rich();
    await within_(io, <EnvironmentCards envs={[withSwitch as never]} />);
    const fe = screen.getByRole("combobox", { name: "Switch frontend" }) as HTMLSelectElement;
    expect(Array.from(fe.options).map((o) => o.value)).toEqual(["built", "watch", "off"]);
    fireEvent.change(fe, { target: { value: "watch" } });
    await act(async () => {});
    expect(io.calls).toContainEqual(["switch", "shop-a", "frontend", "watch"]);
    expect(io.status).toHaveBeenCalledTimes(2);
  });

  const broken = { ...withSwitch, links: [{ from: "web", to: "api", ok: false, detail: "connection refused" }] };
  const repairIo = () => {
    const io = rich();
    io.statusOne = vi.fn(async (id: string) => (io.calls.push(["one", id]), { ok: true, value: { contract: 1, environment: { ...broken, services: web, switchValues: null } } } as EnvironmentAnswer));
    io.repair = vi.fn(async (id: string, service: string) => (io.calls.push(["repair", id, service]), { ok: true, value: { contract: 1, id, service, recreated: [service], state: "ready", reason: null, links: [] } } as EnvironmentAnswer));
    return io;
  };

  it("offers repair for each part at either end of a broken link, recreates that part, then reads again (two-environments 1.3)", async () => {
    const io = repairIo();
    await within_(io, <EnvironmentCards envs={[broken as never]} />);
    expect(screen.getByRole("list", { name: "Broken links" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Repair web" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Repair api" }));
    await act(async () => {});
    expect(io.calls).toContainEqual(["repair", "shop-a", "api"]);
    expect(io.status).toHaveBeenCalledTimes(2);
    expect(io.calls.filter((c) => c[0] === "one")).toHaveLength(2);
  });

  it("repairs an environment on another machine by its machine and id, and offers no repair without the call", async () => {
    const io = repairIo();
    const remote = { ...broken, machine: "box" };
    await within_(io, <EnvironmentCards envs={[remote as never]} />);
    fireEvent.click(screen.getByRole("button", { name: "Repair web" }));
    await act(async () => {});
    expect(io.calls).toContainEqual(["repair", "box/shop-a", "web"]);
    cleanup();
    const none = rich();
    await within_(none, <EnvironmentCards envs={[broken as never]} />);
    expect(screen.getByRole("list", { name: "Broken links" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Repair / })).toBeNull();
  });

  it("shows a refused repair as the window's notice", async () => {
    const io = repairIo();
    io.repair = vi.fn(async () => ({ ok: false, reason: "refused", message: "shop-a is not running", code: 2 }) as EnvironmentAnswer);
    const toast = vi.fn();
    render(
      <EnvironmentsProvider io={io} toast={toast} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentCards envs={[broken as never]} />
      </EnvironmentsProvider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Repair api" }));
    await act(async () => {});
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "alert", text: expect.stringContaining("shop-a is not running") }));
  });

  it("shows a refused switch as the window's notice", async () => {
    const io = rich({ switch: vi.fn(async () => ({ ok: false, reason: "refused", message: "no such switch", code: 2 }) as EnvironmentAnswer) });
    const toast = vi.fn();
    render(
      <EnvironmentsProvider io={io} toast={toast} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentCards envs={[withSwitch as never]} />
      </EnvironmentsProvider>,
    );
    await act(async () => {});
    fireEvent.change(screen.getByRole("combobox", { name: "Switch gps" }), { target: { value: "on" } });
    await act(async () => {});
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ tone: "alert", text: expect.stringContaining("no such switch") }));
  });

  it("never lets an older reading of the parts overwrite a newer one, and drops one that arrives after unmount", async () => {
    let first!: (a: EnvironmentAnswer) => void;
    const io = rich();
    let n = 0;
    io.statusOne = vi.fn((id: string) => {
      n++;
      if (n === 1) return new Promise<EnvironmentAnswer>((r) => (first = r));
      return Promise.resolve(detail([{ service: "web", state: "stopped", health: null }]));
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { unmount } = render(
      <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentCards envs={[withSwitch as never]} />
      </EnvironmentsProvider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await act(async () => {});
    expect(screen.getByText("stopped")).toBeTruthy();
    await act(async () => first(detail(web)));
    expect(screen.getByText("stopped")).toBeTruthy();
    expect(screen.queryByText("running · healthy")).toBeNull();
    unmount();
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });

  it("falls back to the parts from the trees and the switches from their state when the product cannot answer with parts", async () => {
    const io = rich({ statusOne: vi.fn(async () => ({ ok: false, reason: "lacking", message: "", code: 2 }) as EnvironmentAnswer) });
    await within_(io, <EnvironmentCards envs={[withSwitch as never]} />);
    expect(screen.getByText("this tree")).toBeTruthy();
    const gps = screen.getByRole("combobox", { name: "Switch gps" }) as HTMLSelectElement;
    expect(Array.from(gps.options).map((o) => o.value)).toEqual(["on", "off"]);
  });

  it("shows the logs of the environment and of one part, and closes them", async () => {
    const io = rich();
    await within_(io, <EnvironmentCards envs={[withSwitch as never]} />);
    fireEvent.click(screen.getByRole("button", { name: "Logs" }));
    await act(async () => {});
    expect(io.calls).toContainEqual(["logs", "shop-a", "200", ""]);
    expect(screen.getByTestId("env-logs").textContent).toBe("line one\nline two");
    fireEvent.click(screen.getByRole("button", { name: "Logs of web" }));
    await act(async () => {});
    expect(io.calls).toContainEqual(["logs", "shop-a", "200", "web"]);
    fireEvent.click(screen.getByRole("button", { name: "Close logs" }));
    expect(screen.queryByTestId("env-logs")).toBeNull();
  });

  it("offers no switch and no logs when the io has no call for them", async () => {
    await within_(fakeIo(ok([withSwitch])), <EnvironmentCards envs={[withSwitch as never]} />);
    // The card's own switches; the running-environment editor below it (2.3) has a retention select of its own.
    const card = screen.getByRole("region");
    expect(within(card).queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Logs" })).toBeNull();
  });
});

const SHOP: ProjectJson = { id: "p-1", name: "Shop", revision: 1, pinned: false, archived: false, order: 0, members: [{ kind: "repo", path: "/w/shop", remote: null, main: true, present: true }] };

function project(env: EnvironmentsIo) {
  const nav: ProjectsNav = { projects: [SHOP], error: null, reload: vi.fn(), sessions: [], waiting: new Set(), nowMs: 0, accounts: { claude: [], codex: [], antigravity: [] }, open: vi.fn(), start: vi.fn(), files: vi.fn(), selected: null };
  const x = { git: vi.fn(), mappings: vi.fn(async () => []), map: vi.fn(), unmap: vi.fn(), tree: vi.fn(async () => ({ on: false, source: "install", repo: "/w/shop", git: true, shared: [] })) } as unknown as ProjectsIo;
  return within_(env, <ProjectsSlot nav={nav} toast={vi.fn()} io={x} />);
}

describe("the project's Environment tab", () => {
  it("shows the environments with a part in the project's folders", async () => {
    await project(fakeIo(ok([A, record("far", "/w/other")])));
    fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
    expect(screen.getAllByTestId("env-state")).toHaveLength(1);
    expect(screen.getByText("shop-a")).toBeTruthy();
  });
  it("says none runs, and how to start one", async () => {
    await project(fakeIo(ok([record("far", "/w/other")])));
    fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
    expect(screen.getByText(t("envcard.project.empty"))).toBeTruthy();
    expect(screen.getByText("agent-environment up").tagName).toBe("CODE");
  });
  it("shows the install command when Agent Environment is absent, only there", async () => {
    await project(fakeIo({ ok: false, reason: "not-installed", message: "" } as EnvironmentAnswer));
    fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
    expect(screen.getByText(t("envcard.project.absent"))).toBeTruthy();
    expect(screen.getByText("npm install -g @event4u/agent-environment").tagName).toBe("CODE");
  });
  it("offers a start once the product answered: the plan of the project, then up, then status again", async () => {
    const io = fakeIo(ok([record("far", "/w/other")]));
    await project(io);
    fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
    fireEvent.click(screen.getByRole("button", { name: t("environments.start.button") }));
    await act(async () => {});
    expect(io.calls).toContainEqual(["plan", JSON.stringify({ project: "p-1" })]);
    const reads = (io.status as ReturnType<typeof vi.fn>).mock.calls.length;
    await act(async () => void fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Start" })));
    expect(io.calls).toContainEqual(["up", JSON.stringify({ project: "p-1" }), "8h", "{}"]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((io.status as ReturnType<typeof vi.fn>).mock.calls.length).toBe(reads + 1);
  });
  it("offers no start while the product is absent, too old or not answering", async () => {
    for (const a of [{ ok: false, reason: "not-installed", message: "" }, { ok: false, reason: "lacking", message: "" }, { ok: false, reason: "timeout", message: "x" }] as EnvironmentAnswer[]) {
      await project(fakeIo(a));
      fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
      expect(screen.queryByRole("button", { name: t("environments.start.button") })).toBeNull();
      cleanup();
    }
  });
  it("says this Agent Nexus is too old, and relays an unavailable message", async () => {
    await project(fakeIo({ ok: false, reason: "lacking", message: "" } as EnvironmentAnswer));
    fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
    expect(screen.getByText(t("envcard.project.lacking"))).toBeTruthy();
    cleanup();
    await project(fakeIo({ ok: false, reason: "timeout", message: "took too long" } as EnvironmentAnswer));
    fireEvent.click(screen.getByRole("radio", { name: "Environment" }));
    expect(screen.getByText(t("envcard.project.unavailable", { message: "took too long" }))).toBeTruthy();
  });
  it("says it is reading before the first answer, and speaks German", () => {
    setLangForTests("de");
    const nav: ProjectsNav = { projects: [SHOP], error: null, reload: vi.fn(), sessions: [], waiting: new Set(), nowMs: 0, accounts: { claude: [], codex: [], antigravity: [] }, open: vi.fn(), start: vi.fn(), files: vi.fn(), selected: null };
    const x = { git: vi.fn(), mappings: vi.fn(async () => []), map: vi.fn(), unmap: vi.fn(), tree: vi.fn(async () => ({ on: false, source: "install", repo: "/w/shop", git: true, shared: [] })) } as unknown as ProjectsIo;
    render(<ProjectsSlot nav={nav} toast={vi.fn()} io={x} />);
    fireEvent.click(screen.getByRole("radio", { name: "Umgebung" }));
    expect(screen.getByText("Umgebungen werden gelesen…")).toBeTruthy();
  });
});

const TREE = "/w/shop/trees/a";
const repos: WorktreesJson = [
  {
    repository: "/w/shop",
    verdicts: "agent-config",
    worktrees: [
      { path: "/w/shop", head: "a", branch: "main", locked: false, main: true, maker: "other", removable: false, reasons: [], sessions: [], pr: null },
      { path: TREE, head: "b", branch: "feat/a", locked: false, main: false, maker: "nexus", removable: true, reasons: [], sessions: [], pr: null },
      { path: "/w/shop/trees/z", head: "c", branch: "feat/z", locked: false, main: false, maker: "nexus", removable: true, reasons: [], sessions: [], pr: null },
    ],
  },
];
const acts = { openSession: vi.fn(), openEditor: vi.fn(), openTerminal: vi.fn(), openPr: vi.fn(), remove: vi.fn() };

describe("the tree row", () => {
  it("offers the environment only on a tree that has one, and toggles its card", async () => {
    await within_(fakeIo(ok([A])), <WorktreesPage repos={repos} error={null} on={acts} />);
    const rows = screen.getAllByRole("listitem");
    const a = rows.find((r) => r.getAttribute("data-tree") === TREE)!;
    const z = rows.find((r) => r.getAttribute("data-tree") === "/w/shop/trees/z")!;
    expect(within(z).queryByRole("button", { name: t("envcard.tree.button") })).toBeNull();
    expect(screen.queryByTestId("env-state")).toBeNull();
    const btn = within(a).getByRole("button", { name: t("envcard.tree.button") });
    expect(btn.getAttribute("title")).toContain("Ready");
    fireEvent.click(btn);
    expect(screen.getAllByTestId("env-state")).toHaveLength(1);
    fireEvent.click(btn);
    expect(screen.queryByTestId("env-state")).toBeNull();
  });
  it("changes nothing without a reading", () => {
    render(<WorktreesPage repos={repos} error={null} on={acts} />);
    expect(screen.queryByRole("button", { name: t("envcard.tree.button") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("environments.start.button") })).toBeNull();
  });
  it("offers a start on a tree without an environment, for its folder", async () => {
    const io = fakeIo(ok([A]));
    // /w/shop/trees/z is no `.worktrees/<name>` folder, so Agent Environment would not see the tree from --dir alone:
    // the start runs from the main checkout with the tree's name, and the main repository in the tree's folder.
    io.plan = vi.fn(async (place: unknown): Promise<EnvironmentAnswer> => {
      io.calls.push(["plan", JSON.stringify(place)]);
      const inTree = typeof place === "object" && place !== null && "treeDir" in place;
      return { ok: true, value: { contract: 1, plan: { ...(PLAN.ok ? (PLAN.value.plan as object) : {}), id: "shop.z", parts: [{ repository: "shop", dir: inTree ? "/w/shop/trees/z" : "/w/shop", source: inTree ? "flag" : "main" }] } } };
    });
    await within_(io, <WorktreesPage repos={repos} error={null} on={acts} />);
    const rows = screen.getAllByRole("listitem");
    const a = rows.find((r) => r.getAttribute("data-tree") === TREE)!;
    const z = rows.find((r) => r.getAttribute("data-tree") === "/w/shop/trees/z")!;
    expect(within(a).queryByRole("button", { name: t("environments.start.button") })).toBeNull();
    fireEvent.click(within(z).getByRole("button", { name: t("environments.start.button") }));
    await act(async () => {});
    expect(io.calls.filter((c) => c[0] === "plan")).toEqual([
      ["plan", JSON.stringify({ dir: "/w/shop", tree: "z" })],
      ["plan", JSON.stringify({ dir: "/w/shop", tree: "z", treeDir: { repo: "shop", dir: "/w/shop/trees/z" } })],
    ]);
    expect(within(z).getByRole("dialog").textContent).toContain("shop.z");
    fireEvent.click(within(z).getByRole("button", { name: "Cancel" }));
    expect(within(z).queryByRole("dialog")).toBeNull();
  });
});

describe("the session's status bar", () => {
  const place = { cwd: `${TREE}/app`, project: "Shop", branch: "feat/a" };
  it("shows a chip for a matching folder and opens the card; Escape closes it", async () => {
    await within_(fakeIo(ok([A])), <StatusBar place={place} extra={<EnvironmentChip cwd={place.cwd} />} />);
    const chip = screen.getByRole("button", { name: /shop-a/ });
    expect(screen.queryByTestId("env-state")).toBe(null);
    fireEvent.click(chip);
    const panel = screen.getByRole("dialog", { name: t("envcard.panel.label", { id: "shop-a" }) });
    expect(within(panel).getAllByTestId("env-state").length).toBe(1);
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("shows nothing for a folder no environment has", async () => {
    await within_(fakeIo(ok([A])), <StatusBar place={{ ...place, cwd: "/elsewhere" }} extra={<EnvironmentChip cwd="/elsewhere" />} />);
    expect(screen.queryByRole("button", { name: /shop-a/ })).toBeNull();
  });
  it("shows nothing without a reading or without a folder", async () => {
    render(<EnvironmentChip cwd={place.cwd} />);
    await within_(fakeIo(ok([A])), <EnvironmentChip cwd={null} />);
    expect(document.querySelector("button")).toBeNull();
  });
});

describe("review findings (lane envui1)", () => {
  it("an open session card closes when the session's environment changes, never acting on another", async () => {
    const B = record("shop-b", "/w/shop/trees/b");
    const io = fakeIo(ok([A, B]));
    const { rerender } = render(
      <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentChip cwd="/w/shop/trees/a" />
      </EnvironmentsProvider>,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /shop-a/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    rerender(
      <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentChip cwd="/w/shop/trees/b" />
      </EnvironmentsProvider>,
    );
    expect(screen.getByRole("button", { name: /shop-b/ })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("the session card's collision check (road-to-environments-that-leave-the-project-untouched 3.3)", () => {
  const answer = (value: EnvironmentCollisions): EnvironmentCollisionsAnswer => ({ ok: true, value });
  const DB = { alias: "db", network: "ae-shared", projects: ["billing", "crm"], services: ["postgres"] };
  async function openChip(read: (dir: string) => Promise<EnvironmentCollisionsAnswer>, cwd = `${TREE}/app`) {
    await within_(fakeIo(ok([A])), <EnvironmentChip cwd={cwd} readCollisions={read} />);
    fireEvent.click(screen.getByRole("button", { name: /shop-a/ }));
    await act(async () => {});
    return screen.getByRole("dialog");
  }

  it("reads only when the card opens, once per open, for the session's folder", async () => {
    const read = vi.fn(async () => answer({ environment: "shop-a", check: "on", collisions: [] }));
    await within_(fakeIo(ok([A])), <EnvironmentChip cwd={`${TREE}/app`} readCollisions={read} />);
    expect(read).not.toHaveBeenCalled();
    const chip = screen.getByRole("button", { name: /shop-a/ });
    fireEvent.click(chip);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith(`${TREE}/app`);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.click(chip);
    fireEvent.click(chip);
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads again when the session's folder changes while the card is open", async () => {
    const read = vi.fn(async () => answer({ environment: "shop-a", check: "on", collisions: [] }));
    const io = fakeIo(ok([A]));
    const tree = (cwd: string) => (
      <EnvironmentsProvider io={io} toast={vi.fn()} openUrl={vi.fn()} visible={() => true}>
        <EnvironmentChip cwd={cwd} readCollisions={read} />
      </EnvironmentsProvider>
    );
    const { rerender } = render(tree(`${TREE}/app`));
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: /shop-a/ }));
    await act(async () => {});
    rerender(tree(`${TREE}/api`));
    await act(async () => {});
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(read.mock.calls).toEqual([[`${TREE}/app`], [`${TREE}/api`]]);
  });

  // The same lines as Agent Environment's window (packages/environment-ui's CollisionLines), in the window's language.
  const EN = {
    title: "Shared service name",
    hint: "A client on that network may reach either project.",
    none: "No shared service names",
    off: "Collision check off for this project",
    failed: "Collision check could not be read",
  };
  const lines = (panel: HTMLElement) => within(panel).queryAllByTestId("env-collisions");

  it("names every shared service name, the network and the other projects, with the shared component", async () => {
    const panel = await openChip(async () => answer({ environment: "shop-a", check: "on", collisions: [DB, { ...DB, alias: "cache", projects: ["crm"] }] }));
    expect(lines(panel)).toHaveLength(1);
    expect(within(panel).getByText(EN.title)).toBeTruthy();
    const list = within(panel).getByRole("list", { name: EN.title });
    expect(within(list).getByText("db on ae-shared: answered by billing, crm")).toBeTruthy();
    expect(within(list).getByText("cache on ae-shared: answered by crm")).toBeTruthy();
    expect(within(panel).getByText(EN.hint)).toBeTruthy();
  });

  it("says when the project switched the check off, and when nothing is shared", async () => {
    let panel = await openChip(async () => answer({ environment: "shop-a", check: "off", collisions: [] }));
    expect(within(panel).getByText(EN.off)).toBeTruthy();
    expect(within(panel).queryByText(EN.title)).toBeNull();
    cleanup();
    panel = await openChip(async () => answer({ environment: "shop-a", check: "on", collisions: [] }));
    expect(within(panel).getByText(EN.none)).toBeTruthy();
  });

  it("says when the check could not be read, and shows nothing for a folder without an environment", async () => {
    let panel = await openChip(async () => ({ ok: false, reason: "failed", message: "", code: 1 }));
    expect(within(panel).getByText(EN.failed)).toBeTruthy();
    cleanup();
    panel = await openChip(() => Promise.reject(new Error("spawn failed")));
    expect(within(panel).getByText(EN.failed)).toBeTruthy();
    cleanup();
    panel = await openChip(async () => answer({ environment: null, check: null, collisions: [] }));
    expect(lines(panel)).toEqual([]);
  });

  it("shows nothing while the reading is under way", async () => {
    const panel = await openChip(() => new Promise<EnvironmentCollisionsAnswer>(() => {}));
    expect(lines(panel)).toEqual([]);
  });

  it("never reads for a session without an environment", async () => {
    const read = vi.fn(async () => answer({ environment: null, check: null, collisions: [] }));
    await within_(fakeIo(ok([A])), <EnvironmentChip cwd="/elsewhere" readCollisions={read} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("speaks German too", async () => {
    setLangForTests("de");
    const panel = await openChip(async () => answer({ environment: "shop-a", check: "on", collisions: [DB] }));
    expect(within(panel).getByText("Geteilter Dienstname")).toBeTruthy();
    expect(within(panel).getByText("db in ae-shared: es antworten billing, crm")).toBeTruthy();
    cleanup();
    const off = await openChip(async () => answer({ environment: "shop-a", check: "off", collisions: [] }));
    expect(within(off).getByText("Namensprüfung für dieses Projekt aus")).toBeTruthy();
  });
});
