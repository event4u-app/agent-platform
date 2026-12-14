import { describe, expect, it } from "vitest";
import { BUILT_IN_SETTINGS, ContractError, errorOf, parseSettings, parseStatus } from "./contract.js";
import { record } from "./test/fixture.js";

describe("the --json shapes", () => {
  it("reads every environment of status, and the one of status <env>", () => {
    const a = record();
    const b = record({ id: "shop.feature-x", tree: "feature-x", slot: 1, port: 47101 });
    expect(parseStatus(JSON.stringify({ contract: 1, environments: [a, b] })).map((e) => e.id)).toEqual(["shop.main", "shop.feature-x"]);
    expect(parseStatus(JSON.stringify({ contract: 1, environment: b }))[0]?.port).toBe(47101);
  });

  it("reads contract 2 with the three statements, and contract 1 without them", () => {
    const sources = { repositories: [{ repository: "api", path: "/work/shop-api", origin: "tree", head: "a1b2c3d4e5", dirty: true, role: "required" }], mounts: [], builds: [], plannedAt: "2026-12-12T04:00:00Z" };
    const two = record({ sources: sources as never, reachable: { ok: true, at: "2026-12-12T04:00:00Z", detail: "every link and the gateway answered" }, verified: null });
    const [read] = parseStatus(JSON.stringify({ contract: 2, environments: [two] }));
    expect(read?.sources?.repositories[0]?.head).toBe("a1b2c3d4e5");
    expect(read?.reachable?.ok).toBe(true);
    expect(read?.verified).toBeNull();
    const [old] = parseStatus(JSON.stringify({ contract: 1, environments: [record()] }));
    expect(old && "verified" in old).toBe(false);
  });

  it("refuses another contract, an error answer and text that is not JSON", () => {
    expect(() => parseStatus(JSON.stringify({ contract: 3, environments: [] }))).toThrow(ContractError);
    expect(() => parseStatus(JSON.stringify({ contract: 0, environments: [] }))).toThrow(ContractError);
    expect(() => parseStatus(JSON.stringify({ contract: 1, error: { exit: 5, message: "the container engine does not answer" } }))).toThrow(/engine does not answer/);
    expect(() => parseStatus("agent-environment: boom")).toThrow(ContractError);
    expect(errorOf(JSON.stringify({ contract: 1, error: { exit: 2, message: "refused" } }))).toBe("refused");
    expect(errorOf("nope")).toBeNull();
  });

  it("reads settings in both spellings and keeps built-in values for keys the answer lacks", () => {
    const s = parseSettings(JSON.stringify({ contract: 1, settings: { lifetime: "4h", retention: { value: "3d", source: "setting" } } }));
    expect(s.lifetime).toEqual({ value: "4h", source: "setting" });
    expect(s.retention).toEqual({ value: "3d", source: "setting" });
    expect(s.share).toEqual(BUILT_IN_SETTINGS.share);
    expect(s.warning).toEqual(BUILT_IN_SETTINGS.warning);
  });

  it("reads the CLI's settings rows (clock.<name>), ignoring the keys the window does not show", () => {
    const rows = [
      { key: "clock.lifetime", value: "4h", source: "setting", describe: "" },
      { key: "clock.retention", value: "7d", source: "built-in", describe: "" },
      { key: "ports.base", value: "47100", source: "built-in", describe: "" },
    ];
    const s = parseSettings(JSON.stringify({ contract: 1, settings: rows }));
    expect(s.lifetime).toEqual({ value: "4h", source: "setting" });
    expect(s.retention).toEqual({ value: "7d", source: "built-in" });
    expect(s.share).toEqual(BUILT_IN_SETTINGS.share);
  });
});
