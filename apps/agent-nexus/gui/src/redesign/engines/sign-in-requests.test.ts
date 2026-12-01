import { describe, expect, it } from "vitest";
import { routeSignInRequest } from "./sign-in-requests.js";

describe("routeSignInRequest", () => {
  const accounts = [{ id: "claude:MBerg" }, { id: "codex:Matze1" }];
  it("opens the dialog of the account the request names", () => {
    expect(routeSignInRequest({ id: "a", provider: "claude", name: "MBerg" }, accounts)).toEqual({ open: "claude:MBerg" });
    expect(routeSignInRequest({ id: "b", provider: "codex", name: "Matze1" }, accounts)).toEqual({ open: "codex:Matze1" });
  });
  it("an account the window does not know is reported, never opened", () => {
    expect(routeSignInRequest({ id: "c", provider: "claude", name: "Ghost" }, accounts)).toEqual({ unknown: true });
    expect(routeSignInRequest({ id: "d", provider: "codex", name: "MBerg" }, accounts)).toEqual({ unknown: true });
  });
});
