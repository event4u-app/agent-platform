// road-to-environments-wherever-they-run Phase 3: the windows choose and show where an environment runs.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultMachineOf, envKey, parseAllStatus, parseMachines, type MachineRecord } from "../contract.js";
import { setEnvironmentUiLanguage } from "../i18n/index.js";
import { NOW, record } from "../test/fixture.js";
import { EnvironmentCard } from "./EnvironmentCard.js";
import { MachinesPage } from "./MachinesPage.js";
import { Overview } from "./Overview.js";
import { StartDialog } from "./StartDialog.js";

afterEach(() => {
  cleanup();
  act(() => setEnvironmentUiLanguage("en"));
});

const machine = (over: Partial<MachineRecord> = {}): MachineRecord => ({ name: "box", tier: "rented", ssh: "box-host", installed: { version: "0.1.0", home: "/h" }, simulated: null, ...over });

describe("the machine contract", () => {
  it("reads machine list --json, a record from before tiers as rented, --reach's fields when present", () => {
    const text = JSON.stringify({
      contract: 1,
      machines: [
        { name: "office", ssh: "office", tier: "own-site", installed: { version: "0.1.0", home: "/h" }, reachable: true, memoryMiB: 4096, reason: null },
        { name: "s1", ssh: "big", installed: null, simulated: { on: "big", container: "ae-sim-s1", memory: "2g", cpus: null } },
      ],
    });
    const [office, s1] = parseMachines(text);
    expect(office).toEqual({ name: "office", tier: "own-site", ssh: "office", installed: { version: "0.1.0", home: "/h" }, simulated: null, reachable: true, memoryMiB: 4096, reason: null });
    expect(s1?.tier).toBe("rented");
    expect(s1?.simulated).toEqual({ on: "big", memory: "2g", cpus: null });
    expect(s1?.reachable).toBeUndefined();
  });

  it("reads status --all-machines and tells environments with one id apart by machine", () => {
    const text = JSON.stringify({ contract: 1, environments: [record({ machine: "local" }), record({ machine: "s1" })], machines: [{ machine: "s1", tier: "rented", answered: true, reason: null }] });
    const all = parseAllStatus(text);
    expect(all.environments.map(envKey)).toEqual(["shop.main", "s1/shop.main"]);
    expect(all.machines[0]?.answered).toBe(true);
  });

  it("reads machine.default from settings --json, local when absent", () => {
    expect(defaultMachineOf(JSON.stringify({ contract: 1, settings: [{ key: "machine.default", value: "box", source: "setting" }] }))).toBe("box");
    expect(defaultMachineOf(JSON.stringify({ contract: 1, settings: [] }))).toBe("local");
  });
});

describe("the windows show where", () => {
  it("the overview gets a machine column only when something runs elsewhere, and selects by machine and id", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<Overview environments={[record()]} now={NOW} />);
    expect(screen.queryByText("Machine")).toBeNull();
    rerender(<Overview environments={[record({ machine: "local" }), record({ machine: "s1" })]} now={NOW} onSelect={onSelect} selected="s1/shop.main" />);
    expect(screen.getByText("Machine")).toBeTruthy();
    const rows = screen.getAllByTestId("env-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0] as HTMLElement).getByText("This machine")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText("s1")).toBeTruthy();
    expect(rows[1]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(within(rows[0] as HTMLElement).getByRole("button"));
    expect(onSelect).toHaveBeenCalledWith("shop.main");
  });

  it("a card on another machine names it and offers no Open, since its address is that machine's loopback", () => {
    const onOpen = vi.fn();
    const { rerender } = render(<EnvironmentCard env={record()} now={NOW} onOpen={onOpen} />);
    expect(screen.getByRole("button", { name: "Open" })).toBeTruthy();
    expect(screen.queryByTestId("env-machine")).toBeNull();
    rerender(<EnvironmentCard env={record({ machine: "s1" })} now={NOW} onOpen={onOpen} />);
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    expect(screen.getByTestId("env-machine").textContent).toContain("machine connect s1");
    expect(screen.getByText("Only on machine s1")).toBeTruthy();
  });
});

describe("the start dialog chooses the machine (3.1)", () => {
  const base = { target: "main · /w/shop.yml", defaultLifetime: { value: "8h", source: "built-in" as const }, person: true, now: NOW, onCancel: () => {} };

  it("has no machine field without machines, and sends no machine", () => {
    const onStart = vi.fn();
    render(<StartDialog {...base} onStart={onStart} />);
    expect(screen.queryByLabelText("Machine")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart.mock.calls[0]?.[0].machine).toBeUndefined();
  });

  it("preselects the default, offers only machines that can take a start, and sends the choice", () => {
    const onStart = vi.fn();
    render(<StartDialog {...base} machines={[{ name: "box", tier: "rented", ready: true }, { name: "gone", tier: "own-site", ready: false }]} machine="box" onStart={onStart} />);
    const select = screen.getByLabelText("Machine") as HTMLSelectElement;
    expect(select.value).toBe("box");
    expect((within(select).getByRole("option", { name: /gone/ }) as HTMLOptionElement).disabled).toBe(true);
    fireEvent.change(select, { target: { value: "local" } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart.mock.calls[0]?.[0].machine).toBe("local");
  });

  it("falls back to this machine when the default cannot take a start", () => {
    render(<StartDialog {...base} machines={[{ name: "gone", tier: "rented", ready: false }]} machine="gone" onStart={() => {}} />);
    expect((screen.getByLabelText("Machine") as HTMLSelectElement).value).toBe("local");
  });
});

describe("the machines page (3.3)", () => {
  const handlers = () => ({ onAdd: vi.fn(), onInstall: vi.fn(), onUninstall: vi.fn(), onRemove: vi.fn(), onSetDefault: vi.fn() });

  it("for an agent it only shows: no add form, no install, no uninstall", () => {
    const h = handlers();
    render(<MachinesPage machines={[machine({ installed: null })]} defaultMachine="local" person={false} {...h} />);
    expect(screen.queryByRole("form", { name: "Add a machine" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
    expect(screen.getByText(/a person's act/)).toBeTruthy();
  });

  it("names what uninstall deletes before it runs, and passes whether data goes too", () => {
    const h = handlers();
    render(<MachinesPage machines={[machine({ simulated: { on: "big", memory: "2g", cpus: null } })]} defaultMachine="local" person allowData {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Uninstall …" }));
    const group = screen.getByRole("group", { name: "Uninstall box" });
    expect(within(group).getByText(/runtime, its sweep and its home/)).toBeTruthy();
    expect(within(group).getByText(/container, network and volume on big/)).toBeTruthy();
    expect(h.onUninstall).not.toHaveBeenCalled();
    fireEvent.click(within(group).getByRole("checkbox"));
    fireEvent.click(within(group).getByRole("button", { name: "Uninstall" }));
    expect(h.onUninstall).toHaveBeenCalledWith("box", true);
  });

  it("a window that never deletes data offers no data checkbox and names the terminal command", () => {
    const h = handlers();
    render(<MachinesPage machines={[machine()]} defaultMachine="local" person {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Uninstall …" }));
    const group = screen.getByRole("group", { name: "Uninstall box" });
    expect(within(group).queryByRole("checkbox")).toBeNull();
    expect(within(group).getByText(/machine uninstall box --data/)).toBeTruthy();
    fireEvent.click(within(group).getByRole("button", { name: "Uninstall" }));
    expect(h.onUninstall).toHaveBeenCalledWith("box", false);
  });

  it("sets the default, this machine included", () => {
    const h = handlers();
    render(<MachinesPage machines={[machine()]} defaultMachine="box" person {...h} />);
    const rows = screen.getAllByTestId("machine-row");
    fireEvent.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Make default" }));
    expect(h.onSetDefault).toHaveBeenCalledWith("local");
    expect(within(rows[1] as HTMLElement).getByText("Default")).toBeTruthy();
  });

  it("adds a machine over SSH, or a simulated one on an installed real machine; a bad name or alias is not sent", () => {
    const h = handlers();
    render(<MachinesPage machines={[machine({ name: "big" })]} defaultMachine="local" person {...h} />);
    const form = screen.getByRole("form", { name: "Add a machine" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Bad!" } });
    fireEvent.change(within(form).getByLabelText("SSH host"), { target: { value: "-oProxyCommand=x" } });
    expect((within(form).getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "office" } });
    fireEvent.change(within(form).getByLabelText("SSH host"), { target: { value: "office-host" } });
    fireEvent.change(within(form).getByLabelText("Where it stands"), { target: { value: "own-site" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add" }));
    expect(h.onAdd).toHaveBeenLastCalledWith({ kind: "ssh", name: "office", tier: "own-site", ssh: "office-host" });
    fireEvent.click(within(form).getByLabelText("Simulated on a machine"));
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "s1" } });
    fireEvent.change(within(form).getByLabelText("Memory"), { target: { value: "2g" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add" }));
    expect(h.onAdd).toHaveBeenLastCalledWith({ kind: "simulated", name: "s1", tier: "own-site", on: "big", memory: "2g", cpus: null });
  });

  it("speaks German", () => {
    act(() => setEnvironmentUiLanguage("de"));
    render(<MachinesPage machines={[machine()]} defaultMachine="local" person {...handlers()} />);
    expect(screen.getByRole("heading", { name: "Rechner" })).toBeTruthy();
    const row = screen.getByRole("listitem", { name: "Rechner box" });
    expect(within(row).getByText("gemieteter Server")).toBeTruthy();
  });
});
