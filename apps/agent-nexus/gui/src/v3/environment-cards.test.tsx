/** The environment card on the project, the tree and the session's status bar (road-to-environments-started-from-nexus 2.1). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import type { EnvironmentAnswer, ProjectJson, WorktreesJson } from "../ipc.js";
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

describe("EnvironmentCards", () => {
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
