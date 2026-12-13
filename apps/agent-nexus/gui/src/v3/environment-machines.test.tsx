/** Settings › Environments › Machines and the window's acts on another machine (road-to-environments-wherever-they-run 3.2, 3.3). */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { EnvironmentAnswer } from "../ipc.js";
import { setLangForTests } from "../i18n/index.js";
import { splitKey } from "./adapter/environments.js";
import { EnvironmentMachines, type MachinesIo } from "./environment-settings.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const ok = (value: Record<string, unknown>): EnvironmentAnswer => ({ ok: true, value: { contract: 1, ...value } });

function io(person: boolean): MachinesIo & { calls: string[][] } {
  const calls: string[][] = [];
  let machines: Record<string, unknown>[] = [{ name: "box", ssh: "box-host", tier: "rented", installed: { version: "0.1.0", home: "/h" } }];
  let def = "local";
  return {
    calls,
    list: async (reach) => (calls.push(["list", String(reach)]), ok({ machines })),
    settings: async () => ok({ settings: [{ key: "machine.default", value: def, source: "setting" }] }),
    whoami: async () => ok({ caller: person ? "person" : "agent" }),
    add: async (r) => {
      calls.push(["add", r.name, r.kind]);
      machines = [...machines, { name: r.name, ssh: r.kind === "ssh" ? r.ssh : "box-host", tier: r.tier, installed: null }];
      return ok({});
    },
    install: async (n) => (calls.push(["install", n]), ok({})),
    uninstall: async (n) => (calls.push(["uninstall", n]), ok({})),
    remove: async (n) => (calls.push(["remove", n]), ok({})),
    setDefault: async (n) => {
      calls.push(["default", n]);
      def = n;
      return ok({});
    },
  };
}

describe("the machines in Nexus's settings", () => {
  it("a person makes a machine the default and adds one; uninstall never deletes data", async () => {
    const m = io(true);
    render(<EnvironmentMachines io={m} />);
    const row = await screen.findByRole("listitem", { name: "Machine box" });
    fireEvent.click(within(row).getByRole("button", { name: "Make default" }));
    await waitFor(() => expect(m.calls).toContainEqual(["default", "box"]));
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: "Machine box" })).getByText("Default")).toBeTruthy());
    const form = screen.getByRole("form", { name: "Add a machine" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "office" } });
    fireEvent.change(within(form).getByLabelText("SSH host"), { target: { value: "office-host" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(m.calls).toContainEqual(["add", "office", "ssh"]));
    fireEvent.click(within(screen.getByRole("listitem", { name: "Machine box" })).getByRole("button", { name: "Uninstall …" }));
    const group = screen.getByRole("group", { name: "Uninstall box" });
    expect(within(group).queryByRole("checkbox")).toBeNull();
    fireEvent.click(within(group).getByRole("button", { name: "Uninstall" }));
    await waitFor(() => expect(m.calls).toContainEqual(["uninstall", "box"]));
  });

  it("for an agent it only shows", async () => {
    render(<EnvironmentMachines io={io(false)} />);
    await screen.findByRole("listitem", { name: "Machine box" });
    expect(screen.queryByRole("form", { name: "Add a machine" })).toBeNull();
  });
});

describe("an environment's key back into its id and machine", () => {
  it("this machine's is the id; another machine's is machine/id", () => {
    expect(splitKey("shop.main")).toEqual({ id: "shop.main" });
    expect(splitKey("s1/shop.main")).toEqual({ machine: "s1", id: "shop.main" });
  });
});
