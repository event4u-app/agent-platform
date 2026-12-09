import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { RemoteSettings, type RemoteDoorActions, type RemoteStartView } from "./settings.js";

const OFF: RemoteStartView = { projects: ["p-0000000a"], productionProjects: [], production: false, unknown: false, elevated: false };
const PROJECTS = [
  { id: "p-0000000a", name: "Website" },
  { id: "p-0000000b", name: "Docs" },
];

function actions(): RemoteDoorActions {
  return { doorRemove: vi.fn(), doorTitles: vi.fn(), startProject: vi.fn(), startSwitch: vi.fn(), notesClear: vi.fn() };
}

function view(on: RemoteDoorActions, over: { doors?: { name: string; scopes: string[]; titles: boolean }[]; start?: RemoteStartView; refused?: number } = {}) {
  return render(
    <RemoteSettings
      claudeAccounts={[]}
      remoteControl={[]}
      ssh
      on={{ rc: vi.fn(), ssh: vi.fn() }}
      doors={{ doors: over.doors ?? [{ name: "siri", scopes: ["view", "start"], titles: false }], start: over.start ?? OFF, projects: PROJECTS, refused: over.refused ?? 0, on }}
    />,
  );
}

beforeEach(() => setLangForTests("en"));
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("Settings › Remote › Doors and remote start", () => {
  it("lists a door with its scopes, numbers only by default; Remove is the way out and titles is its own switch", () => {
    const on = actions();
    view(on);
    expect(screen.getByText("siri")).toBeTruthy();
    expect(screen.getByText("view · start sessions — numbers only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove door siri" }));
    expect(on.doorRemove).toHaveBeenCalledWith("siri");
    fireEvent.click(screen.getByRole("switch", { name: "Session titles through siri" }));
    expect(on.doorTitles).toHaveBeenCalledWith("siri", true);
  });

  it("no doors: says how to add one", () => {
    view(actions(), { doors: [] });
    expect(screen.getByText("No doors")).toBeTruthy();
    expect(screen.getByText(/agent-nexus remote door add <name>/)).toBeTruthy();
  });

  it("the three start switches are off by default and each turns on by itself; a project chip allows or denies it", () => {
    const on = actions();
    view(on);
    for (const name of ["Production targets", "Projects not allowed above", "Elevated modes"]) expect(screen.getByRole("switch", { name }).getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("switch", { name: "Production targets" }));
    expect(on.startSwitch).toHaveBeenCalledWith("production", true);
    expect(on.startSwitch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Website · allowed" }));
    expect(on.startProject).toHaveBeenCalledWith("p-0000000a", false);
    fireEvent.click(screen.getByRole("button", { name: "Docs · not allowed" }));
    expect(on.startProject).toHaveBeenCalledWith("p-0000000b", true);
  });

  it("refused remote requests are counted with a Clear", () => {
    const on = actions();
    view(on, { refused: 2 });
    expect(screen.getByText(/2 remote requests were refused/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(on.notesClear).toHaveBeenCalledTimes(1);
  });

  it("German: the whole section in German", () => {
    setLangForTests("de");
    view(actions(), { refused: 1, start: { ...OFF, productionProjects: ["p-0000000a"] } });
    expect(screen.getByText("Türen")).toBeTruthy();
    expect(screen.getByText("ansehen · Sitzungen starten — nur Zahlen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tür siri entfernen" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Produktionsziele" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Website · Produktion" })).toBeTruthy();
    expect(screen.getByText(/1 Anfrage von außen wurde abgelehnt/)).toBeTruthy();
  });
});
