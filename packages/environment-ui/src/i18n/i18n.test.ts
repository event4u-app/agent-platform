import { afterEach, describe, expect, it } from "vitest";
import { getLang, setEnvironmentUiLanguage, t, tables, tp } from "./index.js";

describe("language tables", () => {
  afterEach(() => setEnvironmentUiLanguage("en"));

  it("de carries every en key and no other", () => {
    const { en, de } = tables();
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
  });

  it("de keeps every {param} placeholder of the en string", () => {
    const { en, de } = tables();
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    expect(Object.keys(en).filter((k) => JSON.stringify(ph(en[k]!)) !== JSON.stringify(ph(de[k]!)))).toEqual([]);
  });

  it("no string is empty and plural sets are complete", () => {
    for (const table of Object.values(tables())) {
      expect(Object.entries(table).filter(([, v]) => v.trim() === "")).toEqual([]);
      for (const k of Object.keys(table).filter((x) => x.endsWith("_one"))) expect(table[k.replace(/_one$/, "_other")], k).toBeTypeOf("string");
    }
  });

  it("follows the language the window sets, regional tags included", () => {
    setEnvironmentUiLanguage("de-AT");
    expect(getLang()).toBe("de");
    expect(t("env.card.stop")).toBe("Stoppen");
    expect(tp("env.overview.count", 2)).toBe("2 Umgebungen");
    setEnvironmentUiLanguage("fr");
    expect(getLang()).toBe("en");
    expect(tp("env.overview.count", 1)).toBe("1 environment");
  });
});
