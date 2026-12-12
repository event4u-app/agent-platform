import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setEnvironmentUiLanguage } from "../i18n/index.js";
import { NOW, record } from "../test/fixture.js";
import { EnvironmentCard } from "./EnvironmentCard.js";
import { Overview } from "./Overview.js";
import { SettingsPage } from "./SettingsPage.js";
import { StartDialog } from "./StartDialog.js";
import { BUILT_IN_SETTINGS } from "../contract.js";

afterEach(() => {
  cleanup();
  act(() => setEnvironmentUiLanguage("en"));
});

describe("EnvironmentCard", () => {
  it("shows the state, the address, the time left and each part", () => {
    render(<EnvironmentCard env={record()} now={NOW} />);
    expect(screen.getByTestId("env-state").textContent).toBe("Ready");
    expect(screen.getByText("http://127.0.0.1:47100/")).toBeTruthy();
    expect(screen.getByTestId("env-clock").textContent).toBe("Stops in 2 h 0 min");
    const parts = screen.getByRole("list", { name: "Parts" });
    expect(within(parts).getByText("main checkout")).toBeTruthy();
    expect(within(parts).getByText("this tree")).toBeTruthy();
    expect(screen.getByText("Only on this machine")).toBeTruthy();
  });

  it("names the services with their health when the record has them", () => {
    render(<EnvironmentCard env={record({ services: [{ service: "api", state: "running", health: "healthy" }] })} now={NOW} />);
    expect(screen.getByText("running · healthy")).toBeTruthy();
  });

  it("offers stop and extend while it runs, start once stopped, and calls back with the id", () => {
    const onStop = vi.fn();
    const onExtend = vi.fn();
    const onStart = vi.fn();
    const { rerender } = render(<EnvironmentCard env={record()} now={NOW} onStop={onStop} onExtend={onExtend} onStart={onStart} />);
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    fireEvent.click(screen.getByRole("button", { name: "Extend" }));
    expect(onStop).toHaveBeenCalledWith("shop.main");
    expect(onExtend).toHaveBeenCalledWith("shop.main");
    rerender(<EnvironmentCard env={record({ state: "stopped", clocks: { ...record().clocks, retention: { value: "7d", source: "built-in", deadline: "2026-12-19T10:00:00Z" } } })} now={NOW} onStop={onStop} onStart={onStart} />);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByTestId("env-clock").textContent).toBe("Stopped; removed with its data in 7 d 0 h");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledWith("shop.main");
  });

  it("offers no action whose handler is missing", () => {
    render(<EnvironmentCard env={record()} now={NOW} />);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("shows who shares it until when, the warnings, and the one-step extend on a lifetime warning", () => {
    const onExtend = vi.fn();
    const env = record({
      bind: { address: "192.168.1.20", shared: true, sharedBy: "Mathias" },
      clocks: { ...record().clocks, share: { value: "30m", source: "built-in", deadline: "2026-12-12T10:30:00Z" } },
      warnings: [{ clock: "lifetime", deadline: "2026-12-12T10:10:00Z" }, { clock: "share", deadline: "2026-12-12T10:30:00Z" }],
    });
    render(<EnvironmentCard env={env} now={NOW} onExtend={onExtend} />);
    expect(screen.getByTestId("env-shared").textContent).toMatch(/^Shared on 192\.168\.1\.20 until .+, by Mathias$/);
    const warnings = screen.getAllByTestId("env-warning");
    expect(warnings.map((w) => w.firstChild?.textContent)).toEqual(["Stops in 10 min", "Sharing ends in 30 min"]);
    fireEvent.click(within(warnings[0]!).getByRole("button", { name: "Extend" }));
    expect(onExtend).toHaveBeenCalledWith("shop.main");
    expect(within(warnings[1]!).queryByRole("button")).toBeNull();
  });

  it("says a never lifetime and a failure's reason", () => {
    render(<EnvironmentCard env={record({ clocks: { ...record().clocks, lifetime: { value: "never", source: "flag", deadline: null } } })} now={NOW} />);
    expect(screen.getByTestId("env-clock").textContent).toBe("Runs until you stop it");
    cleanup();
    render(<EnvironmentCard env={record({ state: "failed", reason: "probe: web → api" })} now={NOW} />);
    expect(screen.getByText("Why: probe: web → api")).toBeTruthy();
    expect(screen.queryByTestId("env-clock")).toBeNull();
  });

  it("offers a switch only with its handler, from the values the record names", () => {
    const onSwitch = vi.fn();
    const env = record({ switches: { gps: "off", frontend: "built" }, switchValues: { frontend: ["built", "watch", "off"] } });
    render(<EnvironmentCard env={env} now={NOW} />);
    expect(screen.queryAllByRole("combobox")).toEqual([]);
    expect(screen.getByText("gps")).toBeTruthy();
    cleanup();
    render(<EnvironmentCard env={env} now={NOW} onSwitch={onSwitch} />);
    const fe = screen.getByRole("combobox", { name: "Switch frontend" }) as HTMLSelectElement;
    expect(Array.from(fe.options).map((o) => o.value)).toEqual(["built", "watch", "off"]);
    expect(fe.value).toBe("built");
    fireEvent.change(fe, { target: { value: "watch" } });
    expect(onSwitch).toHaveBeenCalledWith("shop.main", "frontend", "watch");
  });

  it("infers the values of a switch from its state when the record names none", () => {
    const env = record({ switches: { gps: "off", queue: "on", fe: "watch", share: "shared" } as never });
    render(<EnvironmentCard env={env} now={NOW} onSwitch={() => {}} />);
    const values = (n: string) => Array.from((screen.getByRole("combobox", { name: `Switch ${n}` }) as HTMLSelectElement).options).map((o) => o.value);
    expect(values("gps")).toEqual(["on", "off"]);
    expect(values("queue")).toEqual(["on", "off"]);
    expect(values("fe")).toEqual(["built", "watch"]);
    expect(values("share")).toEqual(["off", "shared", "own"]);
  });

  it("waits on every switch while busy", () => {
    render(<EnvironmentCard env={record({ switches: { gps: "off" } })} now={NOW} onSwitch={() => {}} busy />);
    expect((screen.getByRole("combobox", { name: "Switch gps" }) as HTMLSelectElement).disabled).toBe(true);
  });

  it("offers logs for the environment and, with parts, for each part", () => {
    const onLogs = vi.fn();
    const env = record({ services: [{ service: "api", state: "running", health: null }, { service: "web", state: "running", health: null }] });
    render(<EnvironmentCard env={env} now={NOW} />);
    expect(screen.queryByRole("button", { name: /Logs/ })).toBeNull();
    cleanup();
    render(<EnvironmentCard env={env} now={NOW} onLogs={onLogs} />);
    fireEvent.click(screen.getByRole("button", { name: "Logs" }));
    expect(onLogs).toHaveBeenLastCalledWith("shop.main", undefined);
    fireEvent.click(screen.getByRole("button", { name: "Logs of web" }));
    expect(onLogs).toHaveBeenLastCalledWith("shop.main", "web");
    cleanup();
    render(<EnvironmentCard env={record()} now={NOW} onLogs={onLogs} />);
    expect(screen.queryByRole("button", { name: "Logs of api" })).toBeNull();
  });

  it("shows the logs it is given in a scrollable block with a close", () => {
    const onCloseLogs = vi.fn();
    render(<EnvironmentCard env={record()} now={NOW} logs={{ service: "api", text: "line one\nline two" }} onCloseLogs={onCloseLogs} />);
    expect(screen.getByTestId("env-logs").textContent).toBe("line one\nline two");
    expect(screen.getByText("Logs of api")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close logs" }));
    expect(onCloseLogs).toHaveBeenCalled();
    cleanup();
    render(<EnvironmentCard env={record()} now={NOW} logs={{ service: null, text: "" }} />);
    expect(screen.getByText("No log lines yet")).toBeTruthy();
  });

  it("follows the language the window sets", () => {
    render(<EnvironmentCard env={record()} now={NOW} onStop={() => {}} />);
    act(() => setEnvironmentUiLanguage("de"));
    expect(screen.getByTestId("env-state").textContent).toBe("Bereit");
    expect(screen.getByRole("button", { name: "Stoppen" })).toBeTruthy();
    expect(screen.getByTestId("env-clock").textContent).toBe("Stoppt in 2 Std. 0 Min.");
  });
});

describe("StartDialog", () => {
  const base = { target: "shop · feature-x", now: NOW, onCancel: () => {} };

  it("presets the lifetime from the resolved default and names its source", () => {
    const onStart = vi.fn();
    render(<StartDialog {...base} defaultLifetime={{ value: "4h", source: "manifest" }} person={false} onStart={onStart} />);
    expect(screen.getByTestId("env-start-default").textContent).toBe("Default (project): 4h");
    expect((screen.getByRole("combobox", { name: "Duration" }) as HTMLSelectElement).value).toBe("4h");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledWith({ for: "4h", switches: {} });
  });

  it("offers never only to a person", () => {
    render(<StartDialog {...base} defaultLifetime={{ value: "never", source: "setting" }} person={false} onStart={() => {}} />);
    expect(screen.queryByRole("radio", { name: "Until I stop it" })).toBeNull();
    expect((screen.getByRole("combobox", { name: "Duration" }) as HTMLSelectElement).value).toBe("8h");
    cleanup();
    const onStart = vi.fn();
    render(<StartDialog {...base} defaultLifetime={{ value: "never", source: "setting" }} person onStart={onStart} />);
    expect((screen.getByRole("radio", { name: "Until I stop it" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledWith({ for: "never", switches: {} });
  });

  it("takes another duration and refuses one the CLI would not read", () => {
    const onStart = vi.fn();
    render(<StartDialog {...base} defaultLifetime={{ value: "8h", source: "built-in" }} person={false} onStart={onStart} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Duration" }), { target: { value: "" } });
    const custom = screen.getByRole("textbox", { name: "Other duration" });
    fireEvent.change(custom, { target: { value: "3 hours" } });
    expect(screen.getByRole("alert").textContent).toBe("Write a duration like 30m, 8h or 7d.");
    expect((screen.getByRole("button", { name: "Start" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(custom, { target: { value: "3h" } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledWith({ for: "3h", switches: {} });
  });

  it("starts until an end time, and passes the switches as set", () => {
    const onStart = vi.fn();
    render(<StartDialog {...base} defaultLifetime={{ value: "8h", source: "built-in" }} person={false} switches={{ gps: "off" }} onStart={onStart} />);
    fireEvent.click(screen.getByRole("radio", { name: "Until a time" }));
    const local = new Date("2026-12-12T18:00:00Z");
    const p = (n: number) => String(n).padStart(2, "0");
    fireEvent.change(screen.getByLabelText("End time"), { target: { value: `${local.getFullYear()}-${p(local.getMonth() + 1)}-${p(local.getDate())}T${p(local.getHours())}:${p(local.getMinutes())}` } });
    fireEvent.click(screen.getByRole("checkbox", { name: "gps" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(onStart).toHaveBeenCalledWith({ for: "2026-12-12T18:00:00Z", switches: { gps: "on" } });
  });
});

describe("Overview", () => {
  it("lists every environment with its time left, memory and sharing", () => {
    const onSelect = vi.fn();
    render(
      <Overview
        now={NOW}
        onSelect={onSelect}
        environments={[
          record({ id: "shop.feature-x", tree: "feature-x", weight: { memoryMiB: 1700 }, bind: { address: "192.168.1.20", shared: true, sharedBy: "Mathias" }, clocks: { ...record().clocks, share: { value: "2h", source: "built-in", deadline: "2026-12-12T11:00:00Z" } } }),
          record({ state: "stopped", clocks: { ...record().clocks, retention: { value: "7d", source: "built-in", deadline: "2026-12-14T10:00:00Z" } } }),
        ]}
      />,
    );
    expect(screen.getByText("2 environments · 1700 MiB")).toBeTruthy();
    const rows = screen.getAllByTestId("env-row").map((r) => Array.from(r.querySelectorAll("td")).map((c) => c.textContent));
    expect(rows[0]).toEqual(["shop.feature-x", "Ready", "2 h 0 min", "1700 MiB", expect.stringMatching(/^shared until .+, by Mathias$/)]);
    expect(rows[1]).toEqual(["shop.main", "Stopped", "removed in 2 d 0 h", "unknown", "this machine"]);
    fireEvent.click(screen.getByRole("button", { name: "shop.main" }));
    expect(onSelect).toHaveBeenCalledWith("shop.main");
  });

  it("tells assistive technology which environment is selected", () => {
    render(<Overview now={NOW} selected="shop.main" onSelect={vi.fn()} environments={[record(), record({ id: "shop.other" })]} />);
    expect(screen.getByRole("button", { name: "shop.main" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "shop.other" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("says when the machine has none", () => {
    render(<Overview environments={[]} now={NOW} />);
    expect(screen.getByText("No environment on this machine.")).toBeTruthy();
    expect(screen.getByText("0 environments")).toBeTruthy();
  });
});

describe("SettingsPage", () => {
  it("saves only what changed, says running environments keep theirs, and refuses a value the CLI would not read", () => {
    const onSave = vi.fn();
    render(<SettingsPage settings={{ ...BUILT_IN_SETTINGS, retention: { value: "3d", source: "setting" } }} onSave={onSave} />);
    expect(screen.getByText(/never changes a running environment/)).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const lifetime = screen.getByRole("textbox", { name: /^Lifetime/ });
    fireEvent.change(lifetime, { target: { value: "eight" } });
    expect(screen.getByRole("alert").textContent).toBe("Write a duration like 30m, 8h or 7d.");
    expect(save.disabled).toBe(true);
    fireEvent.change(lifetime, { target: { value: "4h" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Warn before/ }), { target: { value: "30m" } });
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith({ lifetime: "4h", warning: "30m" });
  });

  it("never calls an unchanged value invalid, even one the CLI wrote that is not a duration", () => {
    const onSave = vi.fn();
    render(<SettingsPage settings={{ ...BUILT_IN_SETTINGS, retention: { value: "never", source: "setting" }, share: { value: "2026-12-24T10:00:00Z", source: "setting" } }} onSave={onSave} />);
    fireEvent.change(screen.getByRole("textbox", { name: /^Lifetime/ }), { target: { value: "4h" } });
    expect(screen.queryByRole("alert")).toBeNull();
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith({ lifetime: "4h" });
  });

  it("refuses an edited value with a leading zero", () => {
    render(<SettingsPage settings={BUILT_IN_SETTINGS} onSave={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: /^Lifetime/ }), { target: { value: "04h" } });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("says the three clocks count from the next start and the warning lead applies at once", () => {
    render(<SettingsPage settings={BUILT_IN_SETTINGS} onSave={vi.fn()} />);
    expect(screen.getByText(/from the next start/)).toBeTruthy();
    expect(screen.getByText(/warning lead applies at once/)).toBeTruthy();
  });
});
