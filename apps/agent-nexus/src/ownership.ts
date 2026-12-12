/**
 * Which product owns the state folder, the background service label and the
 * desktop app's start at login. Exactly one does at a time, and `owner.json` in
 * the state folder records which. While a replace (`replace.ts`) is pending,
 * `replace.json` fences both products.
 *
 * Installed beside Agent Switch, Agent Nexus does the switching (owner decision
 * O7): a record naming Agent Switch never fences Agent Nexus, and Nexus's
 * `activate` takes the record over. Agent Switch passes its commands on to
 * Nexus, and steps its own service down.
 *
 * The record is read before anything installs, repoints or starts a writer.
 * A folder without a record belongs to whoever claims it first, which keeps
 * every install from before this record working.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "./locks.js";
import { OTHER, SELF, type Product } from "./other-product.js";

export const OWNER_FILE = "owner.json";
export const INTENT_FILE = "replace.json";

export interface OwnerRecord {
  v: 1;
  /** npm name of the owning product. */
  product: string;
  /** Raised on every hand-over; a replace's commit step uses it to tell whether it already ran. */
  generation: number;
  /** The CLI the command resolves to, as `activate` recorded it. */
  command: string | null;
  /** Service label (launchd, Task Scheduler) of the owner. */
  service: string;
  /** Bundle id of the desktop app whose login item may exist. */
  autostart: string;
  since: string;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    throw e;
  }
}

/** `read` throws when the file exists but cannot be read. */
export function parseOwner(read: () => string | null): OwnerRecord | null | "unreadable" {
  let text: string | null;
  try {
    text = read();
  } catch {
    return "unreadable";
  }
  if (text === null) return null;
  try {
    const d = JSON.parse(text);
    if (typeof d?.product !== "string" || typeof d?.generation !== "number") return "unreadable";
    return d as OwnerRecord;
  } catch {
    return "unreadable";
  }
}

/** The pending replace, if any. Unreadable counts as pending: it must not be skipped. */
export function parseIntent(read: () => string | null): Record<string, unknown> | null {
  let text: string | null;
  try {
    text = read();
  } catch {
    return {};
  }
  if (text === null) return null;
  try {
    const d = JSON.parse(text);
    return d && typeof d === "object" ? d : {};
  } catch {
    return {};
  }
}

export const readOwner = (root: string) => parseOwner(() => readText(path.join(root, OWNER_FILE)));
export const readIntent = (root: string) => parseIntent(() => readText(path.join(root, INTENT_FILE)));

export function ownerRecord(to: Product, generation: number, command: string | null, since: string): OwnerRecord {
  return { v: 1, product: to.npm, generation, command, service: to.label, autostart: to.bundleId, since };
}

const nameOf = (npm: unknown): string => (npm === SELF.npm ? SELF.name : npm === OTHER.npm ? OTHER.name : String(npm ?? "another product"));

/** Why this product may not install, repoint or start a writer here; null when it may. */
export function fenceRefusal(root: string): string | null {
  const intent = readIntent(root);
  // Past its commit a replace only cleans up after the product it replaced; the new owner may run.
  const committedToSelf = intent?.to === SELF.npm && Array.isArray(intent.done) && intent.done.includes("commit");
  if (intent && !committedToSelf) {
    // The other product's command may be the one being replaced, or gone between the npm steps.
    const known = intent.to === SELF.npm || intent.to === OTHER.npm;
    const npx = `npx ${known ? intent.to : SELF.npm} replace`;
    return known
      ? `A replace of ${nameOf(intent.from)} with ${nameOf(intent.to)} is in progress (${path.join(root, INTENT_FILE)}). Retry after it finishes, or finish it with \`${npx} --recover\` (or undo it with \`${npx} --abort\`). Nothing was changed.`
      : `A replace is in progress, but its record cannot be read (${path.join(root, INTENT_FILE)}). If none is running, remove only that record with \`${npx} --abort --force\`. Nothing was changed.`;
  }
  const owner = readOwner(root);
  if (owner === "unreadable") {
    return `Cannot verify ownership of ${path.join(root, OWNER_FILE)}. Nothing was changed. If no replace is running, delete that file and run \`agent-nexus activate\` to record this product as the owner again.`;
  }
  // A record of Agent Switch's: Nexus takes over beside it, so it is no fence here.
  if (owner && owner.product !== SELF.npm && owner.product !== OTHER.npm) {
    return [
      `${nameOf(owner.product)} is installed for this user. It owns the state folder and the background service (${path.join(root, OWNER_FILE)}).`,
      `To use ${SELF.name} instead, replace it: \`npx ${SELF.npm} replace\`. It keeps your accounts, usage history and routing. Nothing was changed.`,
    ].join("\n");
  }
  return null;
}

function writeRecord(root: string, value: unknown): void {
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, OWNER_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const stamp = () => new Date().toISOString();

/** Creates `file` with `text` only if it does not exist; false when it does.
 *  Written to a side file and linked into place: a killed process or a full
 *  disk never leaves a half record, which would lock the product out. */
export function createWhole(file: string, text: string): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.new`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.linkSync(tmp, file);
    return true;
  } catch (e: any) {
    if (e?.code === "EEXIST") return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

/** Records this product as the owner, or confirms it; takes over from Agent Switch. Throws when an unknown product owns the folder. */
export function claimOwner(root: string, command: string | null, now: () => string = stamp): void {
  // The lock Agent Switch takes to release a stale claim of this product's: a
  // Nexus starting meanwhile makes that release see the change and refuse.
  withFileLockSync(path.join(root, OWNER_FILE), () => claimUnlocked(root, command, now));
}

function claimUnlocked(root: string, command: string | null, now: () => string): void {
  let current = readOwner(root);
  if (current === null) {
    // The first claim is exclusive: two products claiming an empty folder at once get one owner.
    if (createWhole(path.join(root, OWNER_FILE), JSON.stringify(ownerRecord(SELF, 1, command, now()), null, 2) + "\n")) return;
    current = readOwner(root);
  }
  if (current === "unreadable" || current === null) throw new Error(`cannot verify ownership of ${path.join(root, OWNER_FILE)}`);
  if (current.product === OTHER.npm) {
    // Beside Agent Switch, Nexus takes over: a new owner, so a new generation.
    writeRecord(root, ownerRecord(SELF, current.generation + 1, command, now()));
    return;
  }
  if (current.product !== SELF.npm) throw new Error(`the state folder belongs to ${nameOf(current.product)}`);
  writeRecord(root, { ...current, ...ownerRecord(SELF, current.generation, command, current.since) });
}
