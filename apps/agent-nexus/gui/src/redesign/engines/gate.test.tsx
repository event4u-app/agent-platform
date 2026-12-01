import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { emptyViewModel } from "../../vm/load.js";
import { ASProvider } from "../../vm/store.js";
import { ClaimGate } from "./gate.js";

const h = vi.hoisted(() => ({ refuse: null as string | null, started: 0, settle: null as null | (() => void), switchInstalled: false }));
vi.mock("../../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../../ipc.js")>()),
  activateCli: () =>
    new Promise((resolve, reject) => {
      h.settle = () => (h.refuse ? reject(new Error(h.refuse)) : resolve({ cli: "/x/dist/index.js", service: "unchanged" }));
    }),
  applyAutostartDefault: async () => ({ state: "unset" }),
  setMinimizeToDock: async () => {},
  shareStatus: async () => ({ active: false, profiles: [] }),
  besideSwitch: async () => ({ installed: h.switchInstalled, bridged: h.switchInstalled, remove: h.switchInstalled ? "npm uninstall -g @event4u/agent-switch" : null }),
}));

function Engine() {
  useEffect(() => void h.started++, []);
  return null;
}

function mount() {
  render(
    <ASProvider initial={emptyViewModel(0)}>
      <ClaimGate engines={<Engine />}>
        <p>window</p>
      </ClaimGate>
    </ASProvider>,
  );
}

beforeEach(() => {
  h.refuse = null;
  h.started = 0;
  h.settle = null;
  h.switchInstalled = false;
});
afterEach(cleanup);

describe("ClaimGate", () => {
  it("starts no engine while the claim runs, and starts them once it went through", async () => {
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    expect(h.started).toBe(0);
    h.settle!();
    await waitFor(() => expect(h.started).toBe(1));
    expect(screen.getByText("window")).toBeTruthy();
  });

  it("with the other product installed, starts no engine and shows only the refusal", async () => {
    h.refuse = "error: Agent Switch is installed for this user. Only one of Agent Nexus and Agent Switch can be installed.";
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/^Agent Switch is installed/));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.started).toBe(0);
    expect(screen.queryByText("window")).toBeNull();
  });

  it("with Agent Switch installed too, the window and its engines run, and a bar says one of the two is enough", async () => {
    h.switchInstalled = true;
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/One of the two is enough[\s\S]*npm uninstall -g @event4u\/agent-switch/));
    expect(h.started).toBe(1);
    expect(screen.getByText("window")).toBeTruthy();
    screen.getByRole("button", { name: "Dismiss" }).click();
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("without Agent Switch there is no bar", async () => {
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    await waitFor(() => expect(h.started).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("status")).toBeNull();
  });
});
