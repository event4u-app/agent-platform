// @vitest-environment node
import { describe, expect, it } from "vitest";
import cases from "../src-tauri/cli-allowlist.cases.json";
import allowlist from "../src-tauri/cli-allowlist.json";
import { allowedShape, PROGRAM } from "./cli-allowlist.js";
import { ARGS } from "./ipc.js";

describe("what the window may run", () => {
  it("runs agent-environment and nothing else", () => {
    expect(PROGRAM).toBe("agent-environment");
  });

  it("answers every conformance case as src/cli.rs does", () => {
    const wrong = cases.cases.filter((c) => (allowedShape(c.window, c.args) !== null) !== c.allowed);
    expect(wrong).toEqual([]);
  });

  it("allows every call the window makes, from the window that makes it", () => {
    const main: string[][] = [
      ARGS.status(),
      ARGS.whoami(),
      ARGS.plan("/work/shop-environment/agent-environment.yml", "feature-x"),
      ARGS.up("/work/shop-environment/agent-environment.yml", "feature-x", "4h"),
      ARGS.up("/work/shop-environment/agent-environment.yml", "main", "2026-12-24T18:00:00Z"),
      ARGS.start("shop.main"),
      ARGS.stop("shop.main"),
      ARGS.extend("shop.main"),
      ARGS.actions("shop.main"),
      ARGS.run("shop.main", "test"),
      ARGS.run("shop.main", "logs"),
      ARGS.settings(),
      ARGS.setSetting("retention", "3d"),
      ARGS.collisions("/work/shop-environment/agent-environment.yml"),
      ARGS.collisions(),
      ARGS.repair("shop.main", "api"),
      ARGS.repair("shop.main", "db_primary.1", "s1"),
    ];
    expect(main.filter((a) => allowedShape("main", a) === null)).toEqual([]);
    const tray = [ARGS.status(), ARGS.stop("shop.main"), ARGS.extend("shop.main")];
    expect(tray.filter((a) => allowedShape("tray", a) === null)).toEqual([]);
  });

  it("every shape ends in --json; removing data and sharing are not there; never only on up, which the CLI decides", () => {
    for (const c of allowlist.commands) {
      expect(c.args.at(-1), c.id).toBe("--json");
      expect(c.args, c.id).not.toContain("--data");
      expect(c.args, c.id).not.toContain("share");
      expect(c.args, c.id).not.toContain("never");
    }
    expect(allowedShape("main", ARGS.up("/w/a.yml", "main", "never"))).not.toBeNull();
    expect(allowedShape("main", ["remove", "shop.main", "--data", "--json"])).toBeNull();
    expect(allowedShape("main", ["share", "shop.main", "--json"])).toBeNull();
  });

  it("runs a named action, never a shell, from the main window only", () => {
    expect(allowedShape("main", ARGS.run("shop.main", "migrate"))).toBe("run");
    expect(allowedShape("main", ARGS.run("shop.main", "shell"))).toBeNull();
    expect(allowedShape("main", ARGS.run("shop.main", "shell-x"))).toBe("run");
    expect(allowedShape("tray", ARGS.run("shop.main", "test"))).toBeNull();
  });

  it("reads the collision check and repairs one named part, from the main window only", () => {
    expect(allowedShape("main", ARGS.collisions("/w/agent-environment.yml"))).toBe("collisions-manifest");
    expect(allowedShape("main", ARGS.collisions())).toBe("collisions");
    expect(allowedShape("main", ARGS.repair("shop.main", "api"))).toBe("repair");
    expect(allowedShape("main", ["repair", "shop.main", "--machine", "local", "--json"])).toBeNull();
    expect(allowedShape("main", ARGS.repair("shop.main", "-rf"))).toBeNull();
    expect(allowedShape("main", ARGS.repair("shop.main", "a b"))).toBeNull();
    expect(allowedShape("tray", ARGS.repair("shop.main", "api"))).toBeNull();
    expect(allowedShape("tray", ARGS.collisions())).toBeNull();
  });
});
