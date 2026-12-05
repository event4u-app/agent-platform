// The webview's own store (localStorage) passes the same credential check as
// the CLI's stores (privacy roadmap 2.2). Only caches go through here, so a
// write the check refuses, or cannot vouch for because the check itself fails,
// is skipped and the older copy removed: a cache is never a source of truth,
// and the next start reads fresh data instead. Nothing is written unchecked.
import { guardWrite } from "../../src/vendor/secret-guard/index.js";

/** Writes `raw` under `key` when the check passes it; false (and the key removed) otherwise. */
export function guardedSetItem(store: string, key: string, raw: string): boolean {
  let ok = false;
  try {
    ok = guardWrite(store, raw).ok;
  } catch {
    ok = false;
  }
  if (!ok) {
    try {
      localStorage.removeItem(key);
    } catch {
      // no storage: nothing was kept either
    }
    return false;
  }
  localStorage.setItem(key, raw);
  return true;
}
