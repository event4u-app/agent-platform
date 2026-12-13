// The native share confirmation (src-tauri/src/env_share_confirm.rs) words its
// dialogs from src-tauri/env-share-confirm.strings.json, not from the i18n tables:
// the webview passes no text. Every GUI language needs its entry there too.
import stringsJson from "../src-tauri/env-share-confirm.strings.json?raw";
import { describe, expect, it } from "vitest";

const languageDirs = [...new Set(Object.keys(import.meta.glob("./i18n/*/*.ts")).map((f) => f.split("/")[2]!))].sort();
const strings = JSON.parse(stringsJson) as Record<string, Record<string, string>>;
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe("env-share-confirm.strings.json", () => {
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

  it("each act's button reads unlike Cancel and Not now in every language, and the three acts read differently", () => {
    for (const lang of languageDirs) {
      const t = strings[lang]!;
      for (const ok of [t.ok_share, t.ok_share_for, t.ok_keep]) expect(new Set([ok, t.cancel, t.not_now]).size, `${lang} ${ok}`).toBe(3);
      expect(new Set([t.ok_share, t.ok_share_for, t.ok_keep]).size, lang).toBe(3);
    }
  });

  it("the dialog names the data class, plain HTTP, the address and the deadline", () => {
    const facts: Record<string, string[]> = {
      env: ["{id}"],
      class: ["{class}"],
      address: ["{address}"],
      url: ["{url}"],
      until: ["{until}"],
      current: ["{current}"],
      plain_http: [],
      class_real: [],
      intro_keep: ["{id}"],
      // A lengthening counts from now, and says so: never "N min longer".
      title_share_for: ["{minutes}"],
      intro_share_for: ["{minutes}"],
      ok_share_for: ["{minutes}"],
    };
    for (const lang of languageDirs) {
      for (const [key, wanted] of Object.entries(facts)) expect(placeholders(strings[lang]![key] ?? ""), `${lang}.${key}`).toEqual(wanted);
    }
    expect(strings.en!.plain_http).toMatch(/HTTP/);
    expect(strings.en!.class_real).toMatch(/customer data/i);
    expect(strings.en!.ok_share_for).toMatch(/more minutes from now/);
    expect(strings.de!.ok_share_for).toMatch(/Minuten ab jetzt/);
  });

  it("carries the app's own refusals, with their placeholders", () => {
    const refusals: Record<string, string[]> = {
      refuse_windows: [],
      refuse_window: [],
      refuse_window_keep: [],
      refuse_id: [],
      refuse_operation: [],
      refuse_minutes: [],
      refuse_interface: [],
      refuse_all_interfaces: [],
      refuse_not_longer: [],
      refuse_unreadable: [],
      refuse_other: ["{id}"],
      refuse_confirm: [],
      refuse_busy: ["{id}"],
      refuse_buttons: [],
      refuse_folder_link: [],
      refuse_folder_kind: [],
      refuse_folder_unsafe: [],
      error_proof: ["{error}"],
      error_cli: ["{error}"],
    };
    for (const lang of languageDirs) {
      for (const [key, wanted] of Object.entries(refusals)) expect(placeholders(strings[lang]![key] ?? ""), `${lang}.${key}`).toEqual(wanted);
    }
    for (const key of Object.keys(refusals)) expect(strings.de![key], key).not.toBe(strings.en![key]);
    // Windows: no terminal command to try instead, the product refuses it there too.
    for (const lang of languageDirs) expect(strings[lang]!.refuse_windows, lang).not.toMatch(/agent-environment /);
  });
});
