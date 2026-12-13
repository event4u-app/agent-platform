/** The stand-in product both windows' 11.3 tests run against (road-to-an-environment-every-tree-can-start 11.3). */
import { describe, expect, it } from "vitest";
import { parseStatus } from "./contract.js";
import { EXTEND_STEP, extendArgs, fakeProduct, shown, truthOf } from "./testing.js";

describe("fakeProduct", () => {
  it("prints one status --json reading that parseStatus reads as the raw JSON says", () => {
    const p = fakeProduct();
    const text = p.run(["status", "--json"]).stdout;
    expect(shown(parseStatus(text))).toEqual(truthOf(text));
    expect(truthOf(text).map((e) => e.id)).toEqual(["shop.main", "shop.feature-x", "docs.main"]);
  });

  it("`lifetime <env> --extend <d>` adds the duration to the running deadline; the next reading shows it", () => {
    const p = fakeProduct();
    const before = truthOf(p.run(["status", "--json"]).stdout).find((e) => e.id === "shop.main")!;
    expect(p.run(extendArgs("shop.main")).code).toBe(0);
    const after = truthOf(p.run(["status", "--json"]).stdout).find((e) => e.id === "shop.main")!;
    expect(Date.parse(after.lifetime!) - Date.parse(before.lifetime!)).toBe(3_600_000);
    expect(after.retention).toBe(before.retention);
  });

  it("refuses an extend of an environment that is not running, an unknown id and any other call, as the product does", () => {
    const p = fakeProduct();
    const stopped = p.run(extendArgs("docs.main"));
    expect(stopped.code).toBe(2);
    expect(JSON.parse(stopped.stdout).error.message).toMatch(/not running/);
    expect(p.run(extendArgs("nope.main")).code).toBe(1);
    expect(p.run(["remove", "shop.main", "--json"]).code).toBe(2);
  });

  it("the extend both windows send is the product's own call, one step of an hour", () => {
    expect(EXTEND_STEP).toBe("1h");
    expect(extendArgs("shop.main")).toEqual(["lifetime", "shop.main", "--extend", "1h", "--json"]);
  });
});
