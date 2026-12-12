import { afterEach, describe, expect, it } from "vitest";
import { environmentUiLanguage } from "@event4u/environment-ui";
import { getLang, resolveLanguage, setLang, t, tables } from "./index.js";

describe("language tables", () => {
  afterEach(() => setLang("en"));

  it("de carries every en key, keeps every placeholder, and no string is empty", () => {
    const { en, de } = tables();
    expect(Object.keys(de).sort()).toEqual(Object.keys(en).sort());
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
    expect(Object.keys(en).filter((k) => JSON.stringify(ph(en[k]!)) !== JSON.stringify(ph(de[k]!)))).toEqual([]);
    expect(Object.entries(de).filter(([, v]) => v.trim() === "")).toEqual([]);
  });

  it("follows the system language and takes the views along", () => {
    expect(resolveLanguage("de-CH")).toBe("de");
    expect(resolveLanguage("en-GB")).toBe("en");
    expect(resolveLanguage(undefined)).toBe("en");
    setLang("de");
    expect(getLang()).toBe("de");
    expect(environmentUiLanguage()).toBe("de");
    expect(t("app.tab.environments")).toBe("Umgebungen");
  });
});
