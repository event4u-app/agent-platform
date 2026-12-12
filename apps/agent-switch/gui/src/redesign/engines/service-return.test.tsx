import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLangForTests } from "../../i18n/index.js";
import { ServiceReturnOffer } from "./service-return.js";

type Status = { enabled: boolean; due: boolean; since: string | null; fenced: string | null; state?: string; release?: string | null } | null;

const h = vi.hoisted(() => ({
  status: [] as Status[],
  serviceReturnStatus: vi.fn(),
  installService: vi.fn(),
  dismissServiceReturn: vi.fn(),
  releaseNexusClaim: vi.fn(),
}));
vi.mock("../../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../../ipc.js")>()),
  serviceReturnStatus: h.serviceReturnStatus,
  installService: h.installService,
  dismissServiceReturn: h.dismissServiceReturn,
  releaseNexusClaim: h.releaseNexusClaim,
}));

const DUE = { enabled: true, due: true, since: "2026-12-01T10:00:00.000Z", fenced: null };

beforeEach(() => {
  setLangForTests("en");
  h.status = [];
  h.serviceReturnStatus.mockImplementation(async () => (h.status.length > 1 ? h.status.shift()! : h.status[0] ?? null));
  h.installService.mockResolvedValue(undefined);
  h.dismissServiceReturn.mockResolvedValue(undefined);
  h.releaseNexusClaim.mockResolvedValue({ released: true, code: null, message: "" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  setLangForTests("en");
});

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("the offer to bring the service back after Agent Nexus is gone", () => {
  it("appears when the CLI says it is due", async () => {
    h.status = [DUE];
    render(<ServiceReturnOffer />);
    expect(await screen.findByText(/Agent Nexus is gone/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install the service" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "No" })).toBeTruthy();
  });

  for (const [what, status] of [
    ["not due", { enabled: true, due: false, since: null, fenced: null }],
    ["the setting is off", { enabled: false, due: false, since: "2026-12-01T10:00:00.000Z", fenced: null }],
    ["an older CLI without `service return`", null],
  ] as const) {
    it(`shows nothing when ${what}`, async () => {
      h.status = [status];
      render(<ServiceReturnOffer />);
      await settle();
      expect(h.serviceReturnStatus).toHaveBeenCalled();
      expect(screen.queryByRole("status")).toBeNull();
    });
  }

  it("Install runs `service install`, checks again and goes away", async () => {
    h.status = [DUE, { enabled: true, due: false, since: null, fenced: null }];
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Install the service" }));
    await waitFor(() => expect(h.installService).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(h.serviceReturnStatus).toHaveBeenCalledTimes(2);
    expect(h.dismissServiceReturn).not.toHaveBeenCalled();
  });

  it("a failed install keeps the offer and says why", async () => {
    h.status = [DUE];
    h.installService.mockRejectedValueOnce(new Error("launchctl load failed"));
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Install the service" }));
    expect(await screen.findByText(/launchctl load failed/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Install the service" })).toBeTruthy();
  });

  it("No dismisses the record, so the offer is not made again", async () => {
    h.status = [DUE];
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "No" }));
    await waitFor(() => expect(h.dismissServiceReturn).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("status")).toBeNull();
    expect(h.installService).not.toHaveBeenCalled();
  });

  it("the X only hides it for this start: nothing is dismissed", async () => {
    h.status = [DUE];
    render(<ServiceReturnOffer />);
    await screen.findByText(/Agent Nexus is gone/);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("status")).toBeNull();
    expect(h.dismissServiceReturn).not.toHaveBeenCalled();
  });

  it("fenced by an owner record that still names Nexus: says so and offers no Install", async () => {
    h.status = [{ ...DUE, fenced: "Agent Nexus is installed for this user. It owns the state folder (owner.json)." }];
    render(<ServiceReturnOffer />);
    expect(await screen.findByText(/owner record/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Install the service" })).toBeNull();
    expect(h.installService).not.toHaveBeenCalled();
  });

  const STALE = { ...DUE, fenced: "Agent Nexus is installed for this user. (owner.json)", state: "fenced-stale", release: "abc-1" };

  it("fenced but Nexus is gone from every angle: offers to release its claim, only after a confirmation", async () => {
    h.status = [STALE, { ...DUE, state: "due" }];
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    expect(h.releaseNexusClaim).not.toHaveBeenCalled();
    expect(await screen.findByText(/makes Agent Switch the owner/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Release" }));
    await waitFor(() => expect(h.releaseNexusClaim).toHaveBeenCalledWith("abc-1"));
    expect(await screen.findByRole("button", { name: "Install the service" })).toBeTruthy();
    expect(h.installService).not.toHaveBeenCalled();
  });

  it("cancelling the confirmation releases nothing", async () => {
    h.status = [STALE];
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Release Nexus's claim" })).toBeTruthy();
    expect(h.releaseNexusClaim).not.toHaveBeenCalled();
  });

  it("a refused release (Nexus started meanwhile) says why in the window's language and installs nothing", async () => {
    h.status = [STALE];
    h.releaseNexusClaim.mockResolvedValueOnce({ released: false, code: "heartbeat", message: "The claim of Agent Nexus was not released: the background service wrote daemon-state.json 0 min ago." });
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Release" }));
    expect(await screen.findByText(/Not released: Agent Nexus's background service ran a short while ago/)).toBeTruthy();
    expect(screen.queryByText(/daemon-state\.json/)).toBeNull();
    expect(h.installService).not.toHaveBeenCalled();
  });

  it("a refusal in German is German, never the CLI's English", async () => {
    setLangForTests("de");
    h.status = [STALE];
    h.releaseNexusClaim.mockResolvedValueOnce({ released: false, code: "running", message: "The claim of Agent Nexus was not released: a background process is running." });
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Anspruch von Nexus aufheben" }));
    fireEvent.click(await screen.findByRole("button", { name: "Aufheben" }));
    expect(await screen.findByText(/Nicht aufgehoben/)).toBeTruthy();
    expect(screen.queryByText(/was not released/)).toBeNull();
  });

  it("a refusal stays visible when the refreshed status is no longer fenced-stale (a heartbeat appeared)", async () => {
    h.status = [STALE, { ...DUE, fenced: "Agent Nexus is installed for this user.", state: "fenced", release: null }];
    h.releaseNexusClaim.mockResolvedValueOnce({ released: false, code: "heartbeat", message: "x" });
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Release" }));
    expect(await screen.findByText(/Not released: Agent Nexus's background service ran a short while ago/)).toBeTruthy();
    await settle();
    expect(screen.getByText(/Not released/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Release Nexus's claim" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/Not released/)).toBeNull();
  });

  it("a release that could not run at all names the error", async () => {
    h.status = [STALE];
    h.releaseNexusClaim.mockRejectedValueOnce(new Error("spawn failed"));
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Release Nexus's claim" }));
    fireEvent.click(await screen.findByRole("button", { name: "Release" }));
    expect(await screen.findByText(/spawn failed/)).toBeTruthy();
  });

  it("speaks German about the release too", async () => {
    setLangForTests("de");
    h.status = [STALE];
    render(<ServiceReturnOffer />);
    fireEvent.click(await screen.findByRole("button", { name: "Anspruch von Nexus aufheben" }));
    expect(await screen.findByRole("button", { name: "Aufheben" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abbrechen" })).toBeTruthy();
  });

  it("speaks German", async () => {
    setLangForTests("de");
    h.status = [DUE];
    render(<ServiceReturnOffer />);
    expect(await screen.findByText(/Agent Nexus ist weg/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dienst installieren" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Nein" })).toBeTruthy();
  });
});
