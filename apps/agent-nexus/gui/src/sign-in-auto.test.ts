import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSignInAuto, setSignInAuto } from "./settings-store.js";

describe("sign-in steps", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
  });

  it("presses every button by default and remembers a narrower choice", () => {
    expect(getSignInAuto()).toBe("all");
    setSignInAuto("email");
    expect(getSignInAuto()).toBe("email");
    setSignInAuto("off");
    expect(getSignInAuto()).toBe("off");
  });

  it("an unknown stored value falls back to the default", () => {
    localStorage.setItem("agent-switch-sign-in-auto", "bogus");
    expect(getSignInAuto()).toBe("all");
  });
});
