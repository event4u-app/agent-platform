// The Environments page (road-to-environments-started-from-nexus 2.4): every kind of reading, the overview and
// the selected environment's card, and the stripe item that exists only while Agent Environment answers.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { setLangForTests, t } from "../i18n/index.js";
import type { EnvironmentView } from "../environment-bridge.js";
import { EnvironmentsPage } from "./environments.js";
import { leftItems } from "./frame.js";
import { withEnvironmentsPage } from "./adapter/environments-page.js";
import type { EnvironmentActions } from "./adapter/environments.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const record = (id: string, state = "ready") => ({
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
  trees: { shop: { dir: `/w/${id}`, source: "tree" } },
  clocks: { lifetime: { value: "8h", source: "built-in", deadline: "2026-12-12T18:00:00.000Z" }, retention: { value: "7d", source: "built-in", deadline: null }, share: { value: "2h", source: "built-in", deadline: null } },
  databases: [],
  secretKeys: [],
  links: [],
  switches: {},
  bind: { address: "127.0.0.1", shared: false },
  op: null,
  created: "2026-12-12T10:00:00.000Z",
  updated: "2026-12-12T10:00:00.000Z",
});

function actions(): EnvironmentActions {
  return { open: vi.fn(), copy: vi.fn(), start: vi.fn(async () => {}), stop: vi.fn(async () => {}), extend: vi.fn(async () => {}), park: vi.fn(async () => {}), setEnd: vi.fn(async () => {}), setRetention: vi.fn(async () => {}), keepForever: vi.fn(async () => {}), share: vi.fn(async () => {}), lengthen: vi.fn(async () => {}), unshare: vi.fn(async () => {}), dismissCredential: vi.fn() };
}
const now = new Date("2026-12-12T12:00:00.000Z");
const page = (view: EnvironmentView, a = actions(), busy: ReadonlySet<string> = new Set()) => render(<EnvironmentsPage view={view} now={now} busy={busy} actions={a} />);
// Test records are loose JSON; the bridge types them.
const okView = (...ids: string[]) => ({ kind: "ok", environments: ids.map((i) => record(i)), warnings: [] }) as unknown as EnvironmentView;

describe("Environments page", () => {
  it("draws the editor under the selected running environment, wired to the page's actions (roadmap 2.3)", () => {
    const a = actions();
    page(okView("shop-a"), a);
    fireEvent.click(screen.getByRole("button", { name: "Share for 30 min" }));
    expect(a.share).toHaveBeenCalledWith("shop-a", 30);
    fireEvent.click(screen.getByRole("button", { name: "Keep running until I stop it" }));
    expect(a.keepForever).toHaveBeenCalledWith("shop-a");
  });
  it("loading says it is reading", () => {
    page({ kind: "loading" });
    expect(screen.getByText(t("environments.page.loading"))).toBeTruthy();
  });

  it("unavailable shows the product's message as an alert", () => {
    page({ kind: "unavailable", message: "docker is not running" });
    const a = screen.getByRole("alert");
    expect(a.textContent).toContain("docker is not running");
  });

  it("absent names the install command as code", () => {
    page({ kind: "absent" });
    expect(screen.getByText("npm install -g @event4u/agent-environment").tagName).toBe("CODE");
  });

  it("lacking says this Agent Nexus is too old", () => {
    page({ kind: "lacking" });
    expect(screen.getByText(t("environments.page.lacking"))).toBeTruthy();
  });

  it("ok shows the overview and the first environment's card; selecting a row shows that card", () => {
    page(okView("b-env", "a-env"));
    expect(screen.getAllByTestId("env-row")).toHaveLength(2);
    expect(screen.getByLabelText("Environment a-env")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "b-env" }));
    expect(screen.getByLabelText("Environment b-env")).toBeTruthy();
    expect(screen.queryByLabelText("Environment a-env")).toBeNull();
  });

  it("a card action calls the context action with the selected environment", () => {
    const a = actions();
    page(okView("a-env"), a);
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(a.stop).toHaveBeenCalledWith("a-env");
  });

  it("the overview shows the weight a record has and says unknown for one without", () => {
    const view = { kind: "ok", environments: [{ ...record("a-env"), weight: { memoryMiB: 1120 } }, record("b-env")], warnings: [] } as unknown as EnvironmentView;
    page(view);
    const rows = screen.getAllByTestId("env-row");
    expect(rows[0]!.textContent).toContain("1120 MiB");
    expect(rows[1]!.textContent).toContain("unknown");
  });

  it("the selected card offers switches and logs when the actions can", () => {
    const a = { ...actions(), setSwitch: vi.fn(async () => {}), logs: vi.fn(async () => "lines") };
    page({ kind: "ok", environments: [{ ...record("a-env"), switches: { gps: "off" } }], warnings: [] } as unknown as EnvironmentView, a);
    fireEvent.change(screen.getByRole("combobox", { name: "Switch gps" }), { target: { value: "on" } });
    expect(a.setSwitch).toHaveBeenCalledWith("a-env", "gps", "on");
    expect(screen.getByRole("button", { name: "Logs" })).toBeTruthy();
  });

  it("German page text exists", () => {
    setLangForTests("de");
    page({ kind: "lacking" });
    expect(t("environments.page.lacking")).not.toBe("environments.page.lacking");
  });
});

describe("Environments in the stripe", () => {
  const ids = (on: boolean) => leftItems(false, undefined, 0, false, false, false, false, false, false, on).map((i) => i.id);
  it("the item exists only where the window offers the page", () => {
    expect(ids(false)).not.toContain("environments");
    expect(ids(true)).toContain("environments");
  });

  it("the page slot is offered only while the reading is ok", () => {
    const base = {} as never;
    for (const view of [{ kind: "loading" }, { kind: "absent" }, { kind: "lacking" }, { kind: "unavailable", message: "x" }] as EnvironmentView[]) {
      expect(withEnvironmentsPage(view, base).environments).toBeUndefined();
    }
    expect(withEnvironmentsPage(okView("a"), base).environments).toBeTypeOf("function");
  });

  it("keeps the page once offered, so a reading that fails shows its message instead of an empty tab", () => {
    const base = {} as never;
    expect(withEnvironmentsPage({ kind: "unavailable", message: "x" }, base, true).environments).toBeTypeOf("function");
    expect(withEnvironmentsPage({ kind: "loading" }, base, false).environments).toBeUndefined();
  });
});
