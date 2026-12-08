/**
 * `agent-nexus pin <session> <message-id> [--off] [--json]` and `pins <session> --json`
 * (road-to-a-window-that-keeps-its-conversation 4.4, D10). A pin is a reference — the
 * conversation's root, the message id and the part's key — never the text. A person pins; the
 * way out is `--off`.
 */

import { addPin, listPins, messageTokens, removePin } from "../pins.js";
import { die } from "../profiles.js";
import { conversationOf } from "../vendor/agent-core/index.js";
import { openStoreOrDie, realEnv, type CarryEnv } from "./carry.js";

export interface PinResult {
  pinned: boolean;
  id: string;
  key: string;
  root: string;
  removed?: boolean;
}

/** An id as the allowlist's ID class takes it: no control characters or spaces. */
const ID_OK = /^[^\x00-\x20\x7f]+$/;

/** Pin (`on`) or unpin a message of `key`'s conversation. Pinning needs the message to exist in a Claude transcript; unpinning needs nothing. */
export function pinMessage(key: string, id: string, on: boolean, env: CarryEnv): PinResult {
  if (!ID_OK.test(id)) throw new Error("a message id has no spaces or control characters");
  const root = conversationOf(key, env.edges(key)).root;
  if (!on) return { pinned: false, id, key, root, removed: removePin(env.store, root, id) };
  const t = env.target(key);
  if ("error" in t) throw new Error(t.error);
  if (t.provider !== "claude") throw new Error("pins read Claude chats only");
  if (!env.messages(key)?.has(id)) throw new Error(`no message ${id} in ${key}`);
  addPin(env.store, root, id, key);
  return { pinned: true, id, key, root };
}

export interface PinRow {
  id: string;
  key: string;
  tokens: number;
  /** The message is not in its transcript any more. Only present when true. */
  missing?: true;
}

/** The pins of `key`'s conversation, with token counts read from the transcripts. */
export function pinList(key: string, env: CarryEnv): { pins: PinRow[] } {
  const root = conversationOf(key, env.edges(key)).root;
  return {
    pins: listPins(env.store, root).map((p) => {
      const text = env.messages(p.key)?.get(p.id);
      return text === undefined ? { id: p.id, key: p.key, tokens: 0, missing: true as const } : { id: p.id, key: p.key, tokens: messageTokens(text) };
    }),
  };
}

export async function cmdPin(key: string | undefined, id: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key || !id) die("usage: agent-nexus pin <session> <message-id> [--off] [--json]");
  const store = await openStoreOrDie();
  try {
    const r = pinMessage(key, id, !flags.off, realEnv(store));
    if (flags.json) console.log(JSON.stringify(r));
    else console.log(r.pinned ? `Pinned message ${id}. It is copied word for word into what a clear carries over.` : r.removed ? `Unpinned message ${id}.` : `Message ${id} was not pinned.`);
  } catch (err) {
    die((err as Error).message);
  } finally {
    store.close();
  }
}

export async function cmdPins(key: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if (!key) die("usage: agent-nexus pins <session> [--json]");
  const store = await openStoreOrDie();
  try {
    const r = pinList(key, realEnv(store));
    if (flags.json) return void console.log(JSON.stringify(r));
    if (r.pins.length === 0) return void console.log("No pinned messages.");
    for (const p of r.pins) console.log(`${p.id}  ${p.tokens} tokens${p.missing ? "  (not found in its transcript)" : ""}  ${p.key}`);
  } catch (err) {
    die((err as Error).message);
  } finally {
    store.close();
  }
}
