import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { emptyViewModel } from "../../vm/load.js";
import { ASProvider } from "../../vm/store.js";
import { ClaimGate } from "./gate.js";

const h = vi.hoisted(() => ({
  refuse: null as string | null,
  started: 0,
  settle: null as null | (() => void),
  bridge: false,
  claimed: 0,
  returnStatus: null as unknown,
  released: [] as string[],
  refuseRelease: null as string | null,
}));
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
  serviceReturnStatus: async () => h.returnStatus,
  releaseNexusClaim: async (offer: string) => {
    h.released.push(offer);
    if (h.refuseRelease) {
      // Nexus wrote a heartbeat meanwhile: the status is the plain fence now.
      h.returnStatus = { enabled: true, due: false, since: null, fenced: "Agent Nexus is installed for this user.", state: "fenced", release: null };
      return { released: false, code: h.refuseRelease, message: "x" };
    }
    h.refuse = null;
    h.returnStatus = null;
    return { released: true, code: null, message: "" };
  },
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
  h.returnStatus = null;
  h.released = [];
  h.refuseRelease = null;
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

  it("after Nexus was uninstalled while it still owns the folder: the refusal screen offers the release, and the claim runs again after it", async () => {
    h.refuse = "error: Agent Nexus is installed for this user. It owns the state folder, the `agent-switch` command and the background service (owner.json).";
    h.returnStatus = { enabled: true, due: false, since: null, fenced: "Agent Nexus is installed for this user.", state: "fenced-stale", release: "tok-1" };
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/^Agent Nexus is installed/));
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Release" }));
    await waitFor(() => expect(h.released).toEqual(["tok-1"]));
    await waitFor(() => expect(h.claimed).toBe(2));
    h.settle!();
    await waitFor(() => expect(screen.getByText("window")).toBeTruthy());
    await waitFor(() => expect(h.started).toBe(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the refusal screen offers no release while Nexus may still run", async () => {
    h.refuse = "error: Agent Nexus is installed for this user.";
    h.returnStatus = { enabled: true, due: true, since: null, fenced: "Agent Nexus is installed for this user.", state: "fenced", release: null };
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole("button", { name: "Release Nexus's claim" })).toBeNull();
  });

  it("a refused release keeps its message on the refusal screen, and the gate checks the claim again", async () => {
    h.refuse = "error: Agent Nexus is installed for this user.";
    h.refuseRelease = "heartbeat";
    h.returnStatus = { enabled: true, due: false, since: null, fenced: "Agent Nexus is installed for this user.", state: "fenced-stale", release: "tok-2" };
    mount();
    await waitFor(() => expect(h.settle).not.toBeNull());
    h.settle!();
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Release" }));
    expect(await screen.findByText(/Not released: Agent Nexus's background service ran a short while ago/)).toBeTruthy();
    await waitFor(() => expect(h.claimed).toBe(2));
    h.settle!();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText(/Not released/)).toBeTruthy();
  });
});
