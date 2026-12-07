/**
 * Which timeline reader this build carries: a hash of the modules that turn a
 * transcript into a `timeline --json` page. The engine runs in the long-lived
 * background service, often an older build than the CLI that asks it; the CLI
 * names its reader, and an engine with another one is refused, so the CLI reads
 * the file itself and the page is the one this build draws
 * (road-to-views-that-are-told 1.3).
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

const MODULES = ["./claude.js", "./claude-incremental.js", "./events.js", "./page.js", "../activity.js"];

let id: string | null = null;

export function timelineReaderId(): string {
  if (id) return id;
  const h = crypto.createHash("sha256");
  try {
    for (const m of MODULES) h.update(fs.readFileSync(fileURLToPath(new URL(m, import.meta.url))));
    id = h.digest("hex").slice(0, 16);
  } catch {
    // Unreadable sources match nothing: the CLI reads the file itself.
    id = `unread-${crypto.randomUUID()}`;
  }
  return id;
}
