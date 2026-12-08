/**
 * Pinned messages of a conversation (road-to-a-window-that-keeps-its-conversation D10, step 4.4).
 *
 * A pin is a reference — the conversation's root key, a message id and the key of the part the
 * message sits in — never the text: the text stays in the provider's transcript and is read from
 * there when a carry-over needs it (src/carry.ts). A person pins; nothing here pins on its own.
 * Way out: `pin <key> <id> --off`; `removePinsOf` when the conversation's entry goes; `removePinsOfParts` when
 * `sessions rm --purge` or the trash sweep deletes a part's transcript for good.
 */

import { cleanJson } from "./store-guard.js";
import type { Store } from "./store/store.js";

/** More than this is not a pin list but a second transcript. */
export const MAX_PINS = 50;

/** About four bytes a token: the same estimate the note limit uses. */
export const PIN_BYTES_PER_TOKEN = 4;

export interface PinRef {
  root: string;
  id: string;
  /** The part of the conversation the message sits in. */
  key: string;
  pinnedAt: string;
}

/** Tokens a message costs in a carry-over: bytes over four, rounded up. */
export function messageTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / PIN_BYTES_PER_TOKEN);
}

const now = () => new Date().toISOString();

/** Pin a message. Pinning it again changes nothing; a conversation holds at most MAX_PINS. */
export function addPin(store: Store, root: string, id: string, key: string): void {
  // The ids are the only strings stored. An id carrying a credential is refused, not redacted: "[redacted]" would merge two pins.
  const ref = { root, id, key };
  const guarded = cleanJson("store", ref);
  if (guarded === null) throw new Error("not pinned: the credential check is not working");
  if (guarded.root !== root || guarded.id !== id || guarded.key !== key) throw new Error("not pinned: the id looks like a credential");
  const have = store.db.get<{ n: number }>("SELECT count(*) AS n FROM pins WHERE root = ?", root)!.n;
  const already = !!store.db.get("SELECT 1 AS x FROM pins WHERE root = ? AND message_id = ?", root, id);
  if (!already && Number(have) >= MAX_PINS) throw new Error(`a conversation holds at most ${MAX_PINS} pins; unpin one first`);
  store.db.run("INSERT INTO pins (root, message_id, key, pinned_at) VALUES (?, ?, ?, ?) ON CONFLICT (root, message_id) DO NOTHING", root, id, key, now());
}

/** Unpin; false when it was not pinned. */
export function removePin(store: Store, root: string, id: string): boolean {
  return store.db.run("DELETE FROM pins WHERE root = ? AND message_id = ?", root, id).changes > 0;
}

/** The pins of a conversation in the order they were made. */
export function listPins(store: Store, root: string): PinRef[] {
  return store.db
    .all<{ root: string; message_id: string; key: string; pinned_at: string }>("SELECT * FROM pins WHERE root = ? ORDER BY pinned_at, rowid", root)
    .map((r) => ({ root: r.root, id: r.message_id, key: r.key, pinnedAt: r.pinned_at }));
}

/** Drop every pin of a conversation, for when its store entry is deleted. Returns how many went. */
export function removePinsOf(store: Store, root: string): number {
  return store.db.run("DELETE FROM pins WHERE root = ?", root).changes;
}

/** Drop the pins whose part key is one of `keys` (exact keys, never a whole conversation). Returns how many went. */
export function removePinsOfParts(store: Store, keys: string[]): number {
  let n = 0;
  for (const key of new Set(keys)) n += Number(store.db.run("DELETE FROM pins WHERE key = ?", key).changes);
  return n;
}

/** How many pins sit in the part with this key. */
export function countPinsOfPart(store: Store, key: string): number {
  return Number(store.db.get<{ n: number }>("SELECT count(*) AS n FROM pins WHERE key = ?", key)!.n);
}
