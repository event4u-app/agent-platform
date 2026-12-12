/**
 * The window's own translation layer, in the shape of the other GUIs': a flat
 * key → string table per language, `{param}` interpolation. Language follows
 * the system (`navigator.language`); the environment views get the same one
 * through setEnvironmentUiLanguage, so the whole window speaks one language.
 */
import { useSyncExternalStore } from "react";
import { setEnvironmentUiLanguage } from "@event4u/environment-ui";
import { de } from "./de/index.js";
import { en } from "./en/index.js";

export type Lang = "en" | "de";
type Dict = typeof en;
export type TKey = keyof Dict;
export type Params = Record<string, string | number>;

const TABLES: Record<Lang, { readonly [K in TKey]: string }> = { en, de };

export function resolveLanguage(system: string | undefined): Lang {
  return (system ?? "").toLowerCase().startsWith("de") ? "de" : "en";
}

function systemLanguage(): string | undefined {
  try {
    return navigator.language;
  } catch {
    return undefined;
  }
}

let current: Lang = resolveLanguage(systemLanguage());
setEnvironmentUiLanguage(current);
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

/** Switch the live language of the window and of the views (tests, and a later setting). */
export function setLang(lang: Lang): void {
  setEnvironmentUiLanguage(lang);
  if (lang === current) return;
  current = lang;
  try {
    document.documentElement.lang = lang;
  } catch {
    /* no DOM */
  }
  for (const l of listeners) l();
}

export function useLang(): Lang {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getLang,
    getLang,
  );
}

export function t(key: TKey, params?: Params): string {
  const s = TABLES[current][key] ?? en[key] ?? key;
  return params ? s.replace(/\{(\w+)\}/g, (m, name: string) => (params[name] === undefined ? m : String(params[name]))) : s;
}

/** For parity tests. */
export function tables(): Record<Lang, Record<string, string>> {
  return TABLES as Record<Lang, Record<string, string>>;
}
