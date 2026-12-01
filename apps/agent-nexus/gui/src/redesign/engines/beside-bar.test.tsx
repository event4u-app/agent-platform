import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { BesideBar } from "./beside-bar.js";

afterEach(cleanup);

describe("BesideBar placement", () => {
  // Bottom-left it lay over the sidebar's account rows and the account flyout
  // (left 348px, bottom), so their controls could not be clicked.
  it("is docked bottom-right, never bottom-left", () => {
    render(<BesideBar text="Agent Switch is installed too" />);
    const cls = screen.getByRole("status").className.split(/\s+/);
    expect(cls).toContain("right-4");
    expect(cls).not.toContain("left-4");
  });

  it("stays below the overlay and sheet layers (z-40 / z-50)", () => {
    render(<BesideBar text="Agent Switch is installed too" />);
    const z = screen.getByRole("status").className.match(/\bz-(?:\[(\d+)\]|(\d+))\b/);
    expect(z).not.toBeNull();
    expect(Number(z![1] ?? z![2])).toBeLessThan(40);
  });
});
