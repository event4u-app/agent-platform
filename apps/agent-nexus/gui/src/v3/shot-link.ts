/** A screenshot request answered through its session's own composer (road-to-one-bar 9.2). The item's Attach
 *  links that session's composer to the request; only a successful send of an image from that composer, while
 *  the link holds, answers it (the council's split: completion belongs to the send started from the item, not to
 *  any image sent in the session). A link lives for the window's lifetime, by session key, so it survives the
 *  chat view being reused for another tab. */

import { useSyncExternalStore } from "react";
import * as ipc from "../ipc.js";
import type { Attachment } from "./adapter/useBridge.js";

export interface ShotLink {
  /** The request's id (`needs shot <id> …`). */
  shot: string;
  /** The app's own label of the destination session, never the MCP client's name. */
  label: string;
}

const links = new Map<string, ShotLink>();
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());
const pickers = new Map<string, () => void>();
const pending = new Set<string>();

const viaCli = (shot: string) => void ipc.needsShot(shot, "answered").catch(() => {});
let answer: (shot: string) => void = viaCli;

/** Who closes an answered request; the window sets one that also refreshes the queue. `null`: the CLI call alone. */
export function setShotAnswer(fn: ((shot: string) => void) | null): void {
  answer = fn ?? viaCli;
}

/** Links the composer of a session (under each of its keys) to a request, in place of any earlier link there. */
export function linkShot(keys: readonly string[], link: ShotLink): void {
  for (const k of keys) if (k) links.set(k, link);
  changed();
}

export const shotLinkOf = (key: string | null | undefined): ShotLink | null => (key ? (links.get(key) ?? null) : null);

/** The link goes, and with it a picker asked for under its keys and not yet opened (review L8). */
function unlink(shot: string): void {
  for (const [k, l] of links)
    if (l.shot === shot) {
      links.delete(k);
      pending.delete(k);
    }
  changed();
}

/** Drops every link whose request is no longer in the queue (dismissed, expired, answered elsewhere): no answer. */
export function dropShotLinks(alive: ReadonlySet<string>): void {
  const gone = [...links.values()].filter((l) => !alive.has(l.shot));
  if (gone.length) gone.forEach((l) => unlink(l.shot));
}

/** The image type the bridge reads from a file's first bytes (PNG, JPEG, GIF, WebP), the same rule as
 *  src/bridge/attachments.ts `sniffImage`; anything else (an SVG, a PDF) never reaches the chat as a picture. Pure. */
export function sniffImage(b: Uint8Array): string | null {
  const at = (bytes: number[], from = 0) => bytes.every((x, i) => b[from + i] === x);
  if (at([0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (at([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at([0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return "image/webp";
  return null;
}

/** The first bytes of base64 data; empty when it is not base64. Pure. */
function head(data: string): Uint8Array {
  try {
    return Uint8Array.from(atob(data.slice(0, 24)), (c) => c.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

/** How many attachments the bridge will put in the message as images, by their bytes. A dropped path is read by
 *  the bridge alone; `paths` says whether to count those as maybe. Pure. */
export function imagesIn(attachments: readonly Attachment[], paths = false): number {
  return attachments.filter((a) => ("image" in a ? !!sniffImage(head(a.image.data)) : "file" in a ? !!sniffImage(head(a.file.data)) : paths)).length;
}

/** A send from a session's composer. `shown` settles with how many images the chat showed in that message (the
 *  bridge's own confirmation); a stand-in chat's true/false instead counts the attachments' image bytes. Only a
 *  shown image answers. The link is taken at the send, so a link made or dropped meanwhile never counts. */
export function shotSent(keys: readonly (string | null | undefined)[], attachments: readonly Attachment[], shown: unknown): void {
  const link = keys.map(shotLinkOf).find((l) => !!l) ?? null;
  if (!link || imagesIn(attachments, true) < 1) return;
  void Promise.resolve(shown).then(
    (v) => {
      const images = typeof v === "number" ? v : v === false ? 0 : imagesIn(attachments);
      if (images < 1) return;
      // Dropped while the send was on its way (the item left the queue): nothing to answer.
      if (![...links.values()].some((l) => l.shot === link.shot)) return;
      unlink(link.shot);
      answer(link.shot);
    },
    () => undefined,
  );
}

/** The composer of `key` registers how its file picker opens; returns the unregister. */
export function registerPicker(key: string, open: () => void): () => void {
  pickers.set(key, open);
  return () => {
    if (pickers.get(key) === open) pickers.delete(key);
  };
}

/** Opens the picker of the first of `keys` whose composer is shown; otherwise the next one to mount opens it. */
export function requestPick(keys: readonly string[]): void {
  const k = keys.find((x) => pickers.has(x));
  if (k) return void pickers.get(k)!();
  keys.forEach((x) => x && pending.add(x));
}

/** Whether a picker was asked for `key` before its composer mounted; asking takes the request. */
export function takePendingPick(key: string): boolean {
  if (!pending.has(key)) return false;
  pending.clear();
  return true;
}

export function useShotLink(key: string | null | undefined): ShotLink | null {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => void subs.delete(f)),
    () => shotLinkOf(key),
  );
}

/** For tests: no link, picker or request left from an earlier one. */
export function forgetShotLinks(): void {
  links.clear();
  pickers.clear();
  pending.clear();
  changed();
}
