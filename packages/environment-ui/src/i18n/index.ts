// This package's own translation layer, in the shape of the windows' layers:
// a flat key → string table per language, `{param}` interpolation, plurals
// through Intl.PluralRules. The window that shows the views sets the language
// with setEnvironmentUiLanguage; the package never reads a window's settings.
import { useSyncExternalStore } from "react";
import { de } from "./de/index.js";
import { en } from "./en/index.js";

export type Lang = "en" | "de";
type Dict = typeof en;
export type TKey = keyof Dict;
export type PluralKey = TKey extends infer K ? (K extends `${infer B}_other` ? B : never) : never;
export type Params = Record<string, string | number>;

export const LANGUAGES: readonly Lang[] = ["en", "de"];
const TABLES: Record<Lang, { readonly [K in TKey]: string }> = { en, de };

let current: Lang = "en";
const listeners = new Set<() => void>();

/** "de", "de-AT" → de; everything else → en. */
export function setEnvironmentUiLanguage(lang: string): void {
  const next: Lang = lang.toLowerCase().startsWith("de") ? "de" : "en";
  if (next === current) return;
  current = next;
  for (const l of listeners) l();
}

export function getLang(): Lang {
  return current;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The live language; re-renders the caller when it changes. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang, getLang);
}

function interpolate(s: string, params?: Params): string {
  if (!params) return s;
  return s.replace(/\{(\w+)\}/g, (m, name: string) => {
    const v = params[name];
    return v === undefined ? m : String(v);
  });
}

export function t(key: TKey, params?: Params): string {
  return interpolate(TABLES[current][key] ?? en[key] ?? key, params);
}

export function tp(base: PluralKey, count: number, params?: Params): string {
  let cat: string;
  try {
    cat = new Intl.PluralRules(current).select(count);
  } catch {
    cat = count === 1 ? "one" : "other";
  }
  const table = TABLES[current] as Record<string, string>;
  const s = table[`${base}_${cat}`] ?? table[`${base}_other`] ?? base;
  return interpolate(s, { count, ...params });
}

/** A date and time in the live language. */
export function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(current, { dateStyle: "medium", timeStyle: "short" }).format(d);
  } catch {
    return d.toISOString();
  }
}

/** For parity tests. */
export function tables(): Record<Lang, Record<string, string>> {
  return TABLES as Record<Lang, Record<string, string>>;
}
