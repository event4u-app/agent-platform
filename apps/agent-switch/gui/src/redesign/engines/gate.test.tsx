import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { emptyViewModel } from "../../vm/load.js";
import { ASProvider } from "../../vm/store.js";
import { ClaimGate } from "./gate.js";

const h = vi.hoisted(() => ({ refuse: null as string | null, started: 0, settle: null as null | (() => void), bridge: false, claimed: 0 }));
vi.mock("../../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../../ipc.js")>()),
  bridgeStatus: async () => ({ active: h.bridge, nexus: h.bridge ? "/n/dist/index.js" : null }),
  activateCli: () =>
    new Promise((resolve, reject) => {
      h.claimed++;
      h.settle = () => (h.refuse ? reject(new Error(h.refuse)) : resolve({ cli: "/x/dist/index.js", service: "unchanged" }));
    }),
  applyAutostartDefault: async () => ({ state: "unset" }),
  setMinimizeToDock: async () => {},
  shareStatus: async () => ({ active: false, profiles: [] }),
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
  h.bridge = false;
  h.claimed = 0;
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
    h.refuse = "error: Agent Nexus is installed for this user. Only one of Agent Switch and Agent Nexus can be installed.";
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/^Agent Nexus is installed/));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.started).toBe(0);
    expect(screen.queryByText("window")).toBeNull();
  });

  it("beside an Agent Nexus that takes the commands, opens the window with an info bar, claims nothing and starts no engine", async () => {
    h.bridge = true;
    mount();
    await waitFor(() => expect(screen.getByRole("button", { name: "Open Agent Nexus" })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText("window")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/One of the two is enough/);
    expect(h.claimed).toBe(0);
    expect(h.started).toBe(0);
  });

  it("the info bar beside Agent Nexus closes and leaves the window", async () => {
    h.bridge = true;
    mount();
    const close = await screen.findByRole("button", { name: "Dismiss" });
    close.click();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Open Agent Nexus" })).toBeNull());
    expect(screen.getByText("window")).toBeTruthy();
  });
});
