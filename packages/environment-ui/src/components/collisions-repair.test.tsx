import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { brokenLinkParts, collisionReadingOf, type CollisionReading } from "../contract.js";
import { setEnvironmentUiLanguage } from "../i18n/index.js";
import { NOW, record } from "../test/fixture.js";
import { CollisionLines } from "./CollisionLines.js";
import { EnvironmentCard } from "./EnvironmentCard.js";

afterEach(() => {
  cleanup();
  act(() => setEnvironmentUiLanguage("en"));
});

const finding = (over: Record<string, unknown> = {}) => ({
  check: "alias-collision",
  file: "(engine)",
  line: 0,
  detail: "db on network shared is answered by 2 Compose projects",
  alias: "db",
  network: "shared",
  projects: ["ae-shop-0", "legacy"],
  services: ["db", "mysql"],
  environments: ["shop.main"],
  ...over,
});

describe("collisionReadingOf (doctor --collisions --json)", () => {
  it("keeps the alias-collision findings this environment is among, reduced to engine names", () => {
    const json = {
      ok: false,
      collisions: "on",
      engine: null,
      findings: [finding(), finding({ alias: "cache", environments: ["other.main"] }), { check: "foreign-writer", detail: "x" }],
    };
    expect(collisionReadingOf(json, "shop.main")).toEqual({
      kind: "read",
      check: "on",
      collisions: [{ alias: "db", network: "shared", projects: ["ae-shop-0", "legacy"], services: ["db", "mysql"] }],
    });
    expect(collisionReadingOf(json, "nobody.main")).toEqual({ kind: "read", check: "on", collisions: [] });
  });

  it("says off when the project turned the check off, and lists nothing then", () => {
    expect(collisionReadingOf({ collisions: "off", engine: null, findings: [finding()] }, "shop.main")).toEqual({ kind: "read", check: "off", collisions: [] });
  });

  it("is a failed reading when the engine could not be read or the answer is not the doctor's", () => {
    expect(collisionReadingOf({ collisions: "on", engine: "the engine could not list its networks", findings: [] }, "shop.main")).toEqual({ kind: "failed" });
    expect(collisionReadingOf({ findings: [] }, "shop.main")).toEqual({ kind: "failed" });
    expect(collisionReadingOf({ collisions: "on", engine: null }, "shop.main")).toEqual({ kind: "failed" });
    expect(collisionReadingOf({ collisions: "on", engine: null, findings: "none" }, "shop.main")).toEqual({ kind: "failed" });
    expect(collisionReadingOf(null, "shop.main")).toEqual({ kind: "failed" });
    expect(collisionReadingOf("text", "shop.main")).toEqual({ kind: "failed" });
  });

  it("drops an entry whose names are not engine names", () => {
    const json = { collisions: "on", engine: null, findings: [finding({ alias: "<script>" }), finding({ network: "" }), finding({ projects: ["ok", "/abs/path", 3] })] };
    expect(collisionReadingOf(json, "shop.main")).toEqual({ kind: "read", check: "on", collisions: [{ alias: "db", network: "shared", projects: ["ok"], services: ["db", "mysql"] }] });
  });

  it("keeps at most fifty", () => {
    const findings = Array.from({ length: 60 }, (_, i) => finding({ alias: `a${i}` }));
    const r = collisionReadingOf({ collisions: "on", engine: null, findings }, "shop.main");
    expect(r.kind === "read" && r.collisions.length).toBe(50);
  });
});

describe("CollisionLines", () => {
  const show = (reading: CollisionReading | null) => render(<CollisionLines reading={reading} />);

  it("shows nothing while it reads or without a reading", () => {
    const { container, rerender } = show(null);
    expect(container.textContent).toBe("");
    rerender(<CollisionLines reading={{ kind: "reading" }} />);
    expect(container.textContent).toBe("");
  });

  it("names each shared service name with its network and holders, and what it means", () => {
    show({ kind: "read", check: "on", collisions: [{ alias: "db", network: "shared", projects: ["ae-shop-0", "legacy"], services: ["db"] }] });
    expect(screen.getByText("Shared service name")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Shared service name" });
    expect(within(list).getByText("db on shared: answered by ae-shop-0, legacy")).toBeTruthy();
    expect(screen.getByText("A client on that network may reach either project.")).toBeTruthy();
  });

  it("says none, off and could not be read", () => {
    const { rerender } = show({ kind: "read", check: "on", collisions: [] });
    expect(screen.getByText("No shared service names")).toBeTruthy();
    rerender(<CollisionLines reading={{ kind: "read", check: "off", collisions: [] }} />);
    expect(screen.getByText("Collision check off for this project")).toBeTruthy();
    rerender(<CollisionLines reading={{ kind: "failed" }} />);
    expect(screen.getByText("Collision check could not be read")).toBeTruthy();
  });

  it("speaks German when the window does", () => {
    act(() => setEnvironmentUiLanguage("de"));
    show({ kind: "read", check: "on", collisions: [{ alias: "db", network: "shared", projects: ["a", "b"], services: ["db"] }] });
    expect(screen.queryByText("Shared service name")).toBeNull();
    expect(screen.queryByText("A client on that network may reach either project.")).toBeNull();
  });
});

describe("EnvironmentCard: collisions and repair", () => {
  const broken = record({
    links: [
      { from: "web", to: "api", ok: false, detail: "no answer on api:8080" },
      { from: "api", to: "db", ok: true, detail: "" },
      { from: "worker", to: "api", ok: false, detail: "no answer" },
    ],
  });

  it("brokenLinkParts names both ends of every broken link once, sorted", () => {
    expect(brokenLinkParts(broken)).toEqual(["api", "web", "worker"]);
    expect(brokenLinkParts(record())).toEqual([]);
    expect(brokenLinkParts(record({ links: [{ from: "a", to: "b", ok: null, detail: "" }] }))).toEqual([]);
  });

  it("shows the collision reading it is given", () => {
    render(<EnvironmentCard env={record()} now={NOW} collisions={{ kind: "read", check: "on", collisions: [] }} />);
    expect(screen.getByText("No shared service names")).toBeTruthy();
  });

  it("lists the broken links and offers repair for each part in one while it runs", () => {
    const onRepair = vi.fn();
    render(<EnvironmentCard env={broken} now={NOW} onRepair={onRepair} />);
    const list = screen.getByRole("list", { name: "Broken links" });
    expect(within(list).getByText("web → api")).toBeTruthy();
    expect(within(list).getByText("worker → api")).toBeTruthy();
    expect(within(list).queryByText("api → db")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Repair api" }));
    expect(onRepair).toHaveBeenCalledWith("shop.main", "api");
    expect(screen.getByRole("button", { name: "Repair web" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Repair worker" })).toBeTruthy();
  });

  it("offers no repair without the handler, when stopped, or while busy it waits", () => {
    const onRepair = vi.fn();
    const { rerender } = render(<EnvironmentCard env={broken} now={NOW} />);
    expect(screen.getByRole("list", { name: "Broken links" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Repair/ })).toBeNull();
    rerender(<EnvironmentCard env={{ ...broken, state: "stopped" }} now={NOW} onRepair={onRepair} />);
    expect(screen.queryByRole("button", { name: /Repair/ })).toBeNull();
    rerender(<EnvironmentCard env={broken} now={NOW} onRepair={onRepair} busy />);
    expect((screen.getByRole("button", { name: "Repair api" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows no broken-links list when every link answered", () => {
    render(<EnvironmentCard env={record({ links: [{ from: "a", to: "b", ok: true, detail: "" }] })} now={NOW} onRepair={vi.fn()} />);
    expect(screen.queryByRole("list", { name: "Broken links" })).toBeNull();
  });

  it("speaks German for the repair offer", () => {
    act(() => setEnvironmentUiLanguage("de"));
    render(<EnvironmentCard env={broken} now={NOW} onRepair={vi.fn()} />);
    expect(screen.queryByRole("list", { name: "Broken links" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Repair api" })).toBeNull();
  });
});
