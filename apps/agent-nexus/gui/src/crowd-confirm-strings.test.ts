// The native crowd-run confirmation (src-tauri/src/crowd_confirm.rs) words its
// dialog from src-tauri/crowd-confirm.strings.json, not from the i18n tables:
// the webview passes no text. Every GUI language needs its entry there too.
import stringsJson from "../src-tauri/crowd-confirm.strings.json?raw";
import { describe, expect, it } from "vitest";

const languageDirs = [...new Set(Object.keys(import.meta.glob("./i18n/*/*.ts")).map((f) => f.split("/")[2]!))].sort();
const strings = JSON.parse(stringsJson) as Record<string, Record<string, string>>;
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe("crowd-confirm.strings.json", () => {
  it("has an entry for every GUI language and no other", () => {
    expect(languageDirs).toContain("en");
    expect(languageDirs).toContain("de");
    expect(Object.keys(strings).sort()).toEqual(languageDirs);
  });

  it("every language has en's keys, each with en's placeholders and some text", () => {
    const en = strings.en!;
    for (const lang of languageDirs) {
      const table = strings[lang]!;
      expect(Object.keys(table).sort(), lang).toEqual(Object.keys(en).sort());
      for (const key of Object.keys(en)) {
        expect(placeholders(table[key]!), `${lang}.${key}`).toEqual(placeholders(en[key]!));
        expect(table[key]!.trim(), `${lang}.${key}`).not.toBe("");
      }
    }
  });

  it("the three buttons read differently in every language", () => {
    for (const lang of languageDirs) {
      const t = strings[lang]!;
      expect(new Set([t.ok, t.cancel, t.not_now]).size, lang).toBe(3);
    }
  });

  it("carries the app's own refusals, with their placeholders", () => {
    const refusals: Record<string, string[]> = {
      refuse_windows: [],
      refuse_window: [],
      refuse_id: [],
      refuse_unreadable: [],
      refuse_not_found: ["{id}"],
      refuse_not_asked: ["{id}"],
      refuse_busy: ["{id}"],
      refuse_buttons: [],
      refuse_home: [],
      refuse_folder_link: [],
      refuse_folder_kind: [],
      error_proof: ["{error}"],
      error_cli: ["{error}"],
    };
    for (const lang of languageDirs) {
      for (const [key, wanted] of Object.entries(refusals)) expect(placeholders(strings[lang]![key] ?? ""), `${lang}.${key}`).toEqual(wanted);
    }
    for (const key of Object.keys(refusals)) expect(strings.de![key], key).not.toBe(strings.en![key]);
  });
});
