import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setEnvironmentUiLanguage } from "../i18n/index.js";
import { NOW, record } from "../test/fixture.js";
import { RunningEditor } from "./RunningEditor.js";
import { shareCredentialOf } from "../contract.js";

afterEach(() => {
  cleanup();
  act(() => setEnvironmentUiLanguage("en"));
});

const handlers = () => ({ onExtend: vi.fn(), onSetEnd: vi.fn(), onKeepForever: vi.fn(), onStop: vi.fn(), onRetention: vi.fn(), onShare: vi.fn(), onLengthen: vi.fn(), onUnshare: vi.fn() });
const shared = () => record({ bind: { address: "192.168.1.20", shared: true } });

describe("RunningEditor", () => {
  it("draws nothing for an environment that does not run", () => {
    const { container } = render(<RunningEditor env={record({ state: "stopped" })} now={NOW} {...handlers()} />);
    expect(container.textContent).toBe("");
  });

  it("extends by one step, keeps indefinitely and stops now, each with the id", () => {
    const h = handlers();
    render(<RunningEditor env={record()} now={NOW} {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Extend by one step" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep running until I stop it" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop now" }));
    expect(h.onExtend).toHaveBeenCalledWith("shop.main");
    expect(h.onKeepForever).toHaveBeenCalledWith("shop.main");
    expect(h.onStop).toHaveBeenCalledWith("shop.main");
  });

  it("sets an end time as an ISO instant ending in Z", () => {
    const h = handlers();
    render(<RunningEditor env={record()} now={NOW} {...h} />);
    const local = new Date("2026-12-13T09:30:00Z");
    const p = (n: number) => String(n).padStart(2, "0");
    const value = `${local.getFullYear()}-${p(local.getMonth() + 1)}-${p(local.getDate())}T${p(local.getHours())}:${p(local.getMinutes())}`;
    fireEvent.change(screen.getByLabelText("End time"), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Set end time" }));
    expect(h.onSetEnd).toHaveBeenCalledTimes(1);
    const [id, iso] = h.onSetEnd.mock.calls[0] as [string, string];
    expect(id).toBe("shop.main");
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(new Date(iso).getTime()).toBe(new Date(value).getTime());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses an end time in the past, and one that is empty, without calling back", () => {
    const h = handlers();
    render(<RunningEditor env={record()} now={NOW} {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Set end time" }));
    expect(screen.getByRole("alert").textContent).toBe("Pick a time that has not passed yet.");
    fireEvent.change(screen.getByLabelText("End time"), { target: { value: "2020-01-01T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Set end time" }));
    expect(screen.getByRole("alert").textContent).toBe("Pick a time that has not passed yet.");
    expect(h.onSetEnd).not.toHaveBeenCalled();
  });

  it("sets how long it is kept after it stops", () => {
    const h = handlers();
    render(<RunningEditor env={record()} now={NOW} {...h} />);
    fireEvent.change(screen.getByLabelText("Keep after stop"), { target: { value: "1d" } });
    fireEvent.click(screen.getByRole("button", { name: "Set retention" }));
    expect(h.onRetention).toHaveBeenCalledWith("shop.main", "1d");
  });

  it("offers share for 15 and 30 minutes only while it is not shared", () => {
    const h = handlers();
    render(<RunningEditor env={record()} now={NOW} {...h} />);
    fireEvent.click(screen.getByRole("button", { name: "Share for 15 min" }));
    fireEvent.click(screen.getByRole("button", { name: "Share for 30 min" }));
    expect(h.onShare.mock.calls).toEqual([["shop.main", 15], ["shop.main", 30]]);
    expect(screen.queryByRole("button", { name: "Stop sharing" })).toBeNull();
    expect(screen.queryByRole("button", { name: "15 more minutes from now" })).toBeNull();
  });

  it("while shared it offers to lengthen by 15 and 30 minutes and to stop sharing, never to share again", () => {
    const h = handlers();
    render(<RunningEditor env={shared()} now={NOW} {...h} />);
    expect(screen.queryByRole("button", { name: "Share for 15 min" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "15 more minutes from now" }));
    fireEvent.click(screen.getByRole("button", { name: "30 more minutes from now" }));
    fireEvent.click(screen.getByRole("button", { name: "Stop sharing" }));
    expect(h.onLengthen.mock.calls).toEqual([["shop.main", 15], ["shop.main", 30]]);
    expect(h.onUnshare).toHaveBeenCalledWith("shop.main");
  });

  it("offers no action whose callback is missing, and disables every action while busy", () => {
    const { rerender } = render(<RunningEditor env={record()} now={NOW} onStop={vi.fn()} />);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Stop now"]);
    rerender(<RunningEditor env={shared()} now={NOW} busy {...handlers()} />);
    const buttons = screen.getAllByRole("button") as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(5);
    for (const b of buttons) expect(b.disabled).toBe(true);
  });

  it("speaks German when the window does", () => {
    act(() => setEnvironmentUiLanguage("de"));
    render(<RunningEditor env={record()} now={NOW} {...handlers()} />);
    expect(screen.getByRole("button", { name: "15 Min. teilen" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Um einen Schritt verlängern" })).toBeTruthy();
  });

  it("shows a lengthening in German as minutes from now", () => {
    act(() => setEnvironmentUiLanguage("de"));
    render(<RunningEditor env={shared()} now={NOW} {...handlers()} />);
    expect(screen.getByRole("button", { name: "15 Minuten ab jetzt" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "30 Minuten ab jetzt" })).toBeTruthy();
  });

  describe("the credential of a new share", () => {
    const credential = { url: "http://192.168.1.20:47101", user: "me", password: "p4ss-w0rd", until: "2026-12-12T12:30:00.000Z" };

    it("is shown once with url, user, password, a copy button each and the once-only line; dismissing calls back", () => {
      const h = { ...handlers(), onDismissCredential: vi.fn() };
      render(<RunningEditor env={shared()} now={NOW} credential={credential} {...h} />);
      for (const v of [credential.url, credential.user, credential.password]) expect(screen.getByText(v)).toBeTruthy();
      expect(screen.getByText(/Shown only once/)).toBeTruthy();
      for (const f of ["Address", "User", "Password"]) expect(screen.getByRole("button", { name: `Copy ${f}` })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(h.onDismissCredential).toHaveBeenCalledWith("shop.main");
    });

    it("copies the password to the clipboard", () => {
      const writeText = vi.fn(async () => {});
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      render(<RunningEditor env={shared()} now={NOW} credential={credential} {...handlers()} />);
      fireEvent.click(screen.getByRole("button", { name: "Copy Password" }));
      expect(writeText).toHaveBeenCalledWith("p4ss-w0rd");
    });

    it("is not drawn once the environment is no longer shared, and nothing is written to storage", () => {
      const spy = vi.spyOn(Storage.prototype, "setItem");
      const { rerender } = render(<RunningEditor env={shared()} now={NOW} credential={credential} {...handlers()} />);
      expect(screen.queryByText("p4ss-w0rd")).not.toBeNull();
      rerender(<RunningEditor env={record()} now={NOW} credential={credential} {...handlers()} />);
      expect(screen.queryByText("p4ss-w0rd")).toBeNull();
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it("is read from a share answer, and only when it carries all four fields", () => {
      expect(shareCredentialOf({ url: "u", user: "me", password: "x", until: "t", other: 1 })).toEqual({ url: "u", user: "me", password: "x", until: "t" });
      expect(shareCredentialOf({ contract: 1 })).toBeNull();
      expect(shareCredentialOf({ url: "u", user: "me", until: "t" })).toBeNull();
    });
  });
});
