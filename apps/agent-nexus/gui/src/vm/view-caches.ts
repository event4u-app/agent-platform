/**
 * The webview's caches of what the product read (store-manifest row
 * webview-storage): the view-model snapshots and the slow cache. They hold
 * session titles, summaries and doctor/tooling output, so they go when an
 * account is signed out or removed, and from Settings › Stored data
 * (road-to-stores-that-leave-with-their-owner 2.2). A cache is never a source
 * of truth: the next read fills it again from what is there now.
 */

import { clearSlowCache } from "./slow-cache.js";
import { clearSnapshots } from "./snapshot.js";

/** Removes both caches; returns how many localStorage entries went. Never throws. */
export function clearViewCaches(): number {
  return clearSnapshots() + (clearSlowCache() ? 1 : 0);
}
