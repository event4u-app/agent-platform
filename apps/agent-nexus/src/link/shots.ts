/**
 * Screenshot asks (docs/contracts/mcp.md § Asking for a screenshot): a tier-1
 * MCP caller asks the person for a screenshot in the caller's own session. The
 * ask is a record and nothing else. The person answers with that session's own
 * composer — they pick the file, see it and press Send — so no picture, no path
 * and no id ever travels back over MCP.
 *
 * One file per ask under `<root>/mcp/shots/`, written whole under one directory
 * lock. Every file is a writable file any local process could forge, so a read
 * applies every rule again ({@link validShot}); what fails one is not an ask.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { ROOT } from "../profiles.js";
import { cleanJson, refuseSecrets, StoreRefused } from "../store-guard.js";
import { stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { chmodConfined, listConfined, readConfinedText, removeConfined, withConfinedLock } from "../plain-read.js";
import { ACCOUNT, SESSION_KEY, confineStore, existingStore } from "./proposals.js";

export const SHOT_SCHEMA = 1;
export const SHOTS_STORE = "mcp-shots";
/** An ask nobody answered in this time no longer waits; computed on read, never written. */
export const SHOT_TTL_MS = 24 * 3_600_000;
/** After a dismiss, the same session may not ask again for this long. */
export const SHOT_COOLDOWN_MS = 10 * 60_000;
export const SHOTS_PENDING_MAX = 20;
export const SHOT_REASON_MAX = 300;
const PRUNE_AFTER_MS = 7 * 24 * 3_600_000;
/** A record dated further ahead than this clock skew was not written by this store. */
export const SHOT_SKEW_MS = 5 * 60_000;
/** A temp file left by a write that died is removed by prune after this long. */
const TMP_AFTER_MS = 3_600_000;
/** An ask is well under a kilobyte; a file far larger is not one this store wrote. */
const SHOT_FILE_MAX = 64 * 1024;

export type ShotState = "pending" | "answered" | "dismissed";

export interface Shot {
  v: typeof SHOT_SCHEMA;
  id: string;
  account: string;
  session: string;
  /** `clientInfo.name` as the caller named itself: secondary information, never the label. */
  client: string;
  reason: string;
  createdAt: string;
  state: ShotState;
  decidedAt?: string;
}

/** Why an ask was refused: one category, counted from the audit log. */
export type ShotRefusal =
  | "no-session"
  | "no-composer"
  | "not-bound"
  | "pending"
  | "cooldown"
  | "too-many"
  | "reason-empty"
  | "reason-long"
  | "reason-lines"
  | "reason-control"
  | "reason-link"
  | "reason-secret"
  | "store";

/** A refused ask: the message starts with its category and never quotes the reason. */
export class ShotRefused extends Error {
  constructor(
    readonly category: ShotRefusal,
    message: string,
  ) {
    super(`screenshot ask refused (${category}): ${message}`);
    this.name = "ShotRefused";
  }
}

const ID = /^[0-9a-f]{16}$/;
// Every C0 and C1 control and DEL; a line break is its own category.
const CONTROL = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
const LINE_BREAK = /[\n\r\u2028\u2029\u0085]/;

/** The reason as it is kept, trimmed; throws {@link ShotRefused} with a `reason-*` category. */
export function checkReason(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) throw new ShotRefused("reason-empty", `"reason" is one short line saying what the picture should show`);
  const r = v.trim();
  if (r.length > SHOT_REASON_MAX) throw new ShotRefused("reason-long", `"reason" is at most ${SHOT_REASON_MAX} characters`);
  if (LINE_BREAK.test(r)) throw new ShotRefused("reason-lines", `"reason" is one line`);
  if (CONTROL.test(r)) throw new ShotRefused("reason-control", `"reason" holds a control character`);
  if (r.includes("://") || r.includes("](")) throw new ShotRefused("reason-link", `"reason" is plain text without a link`);
  try {
    refuseSecrets(SHOTS_STORE, r);
  } catch (e) {
    if (e instanceof StoreRefused && e.refusal.reason === "secret-found") throw new ShotRefused("reason-secret", `"reason" looks like it holds a credential`);
    throw new ShotRefused("store", "the credential check is not working, so nothing was saved");
  }
  return r;
}

const iso = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

/** Whether a parsed file is an ask this store would have written, under its own name, by `now`. */
export function validShot(o: unknown, id: string, now: number = Date.now()): o is Shot {
  if (!o || typeof o !== "object") return false;
  const s = o as Record<string, unknown>;
  if (s.v !== SHOT_SCHEMA || s.id !== id || !ID.test(id)) return false;
  if (typeof s.account !== "string" || !ACCOUNT.test(s.account)) return false;
  if (typeof s.session !== "string" || !SESSION_KEY.test(s.session) || !s.session.startsWith(`${s.account}/`)) return false;
  if (typeof s.client !== "string" || !/^[\w.-]{1,40}$/.test(s.client)) return false;
  if (!iso(s.createdAt) || (s.decidedAt !== undefined && !iso(s.decidedAt))) return false;
  if (Date.parse(s.createdAt) > now + SHOT_SKEW_MS) return false;
  if (s.state !== "pending" && s.state !== "answered" && s.state !== "dismissed") return false;
  if ((s.state === "pending") !== (s.decidedAt === undefined)) return false;
  try {
    return checkReason(s.reason) === s.reason;
  } catch {
    return false;
  }
}

/** Waiting now: pending, younger than {@link SHOT_TTL_MS} and not dated beyond the clock skew. */
export const waiting = (s: Shot, now: number): boolean => {
  const at = Date.parse(s.createdAt);
  return s.state === "pending" && at + SHOT_TTL_MS > now && at <= now + SHOT_SKEW_MS;
};

export const shotsDir = (root: string = ROOT): string => path.join(root, "mcp", "shots");

/** Test seams: `beforeCommit` runs between a decision's last read and its rename. */
export interface ShotStoreHooks {
  beforeCommit?: (id: string) => void;
}

export class ShotStore {
  constructor(
    private readonly dir: string = shotsDir(),
    private readonly now: () => number = Date.now,
    private readonly hooks: ShotStoreHooks = {},
  ) {}

  /** The checked folder while the lock is held; every write and delete goes through it. */
  private box: ConfinedDir | null = null;

  /**
   * The folder holds asks of every session: owner only, whoever made it looser
   * (no modes on Windows). Through the checked folder, never by path: a link in
   * its place leaves the folder behind it as it was.
   */
  private tighten(c: ConfinedDir): void {
    chmodConfined(c, 0o700);
  }

  /** The folder reads go through: the one held under the lock, else the store as it stands (null: nothing to read). */
  private where(): ConfinedDir | null {
    return this.box ?? existingStore(this.dir, "screenshot asks");
  }

  private locked<T>(fn: () => T): T {
    const box = confineStore(this.dir, "screenshot asks");
    this.tighten(box);
    // `<box.dir>/shots.lock`, the name older processes take too; released only while it is still this one.
    return withConfinedLock(box, "shots", () => {
      this.box = box;
      try {
        return fn();
      } finally {
        this.box = null;
      }
    });
  }

  private confined(): ConfinedDir {
    if (!this.box) throw new Error("screenshot asks: a write outside the store lock");
    return this.box;
  }

  private raw(id: string, c: ConfinedDir | null = this.where()): string | null {
    return c && ID.test(id) ? readConfinedText(c, `${id}.json`, SHOT_FILE_MAX) : null;
  }

  private parse(id: string, raw: string | null): Shot | null {
    if (!ID.test(id) || raw === null) return null;
    try {
      const o: unknown = JSON.parse(raw);
      return validShot(o, id, this.now()) ? o : null;
    } catch {
      return null;
    }
  }

  private read(id: string, c: ConfinedDir | null = this.where()): Shot | null {
    return ID.test(id) ? this.parse(id, this.raw(id, c)) : null;
  }

  /** Write the record whole; `expect`: only if the file still holds exactly that text right before the rename. */
  private write(s: Shot, expect?: string): "written" | "refused" | "changed" {
    const clean = cleanJson(SHOTS_STORE, s);
    if (clean === null) return "refused";
    const changed = new Error("changed");
    try {
      writeConfined(this.confined(), `${s.id}.json`, JSON.stringify(clean, null, 2) + "\n", {
        rename: (tmp, file) => {
          if (expect !== undefined) {
            this.hooks.beforeCommit?.(s.id);
            // writeConfined removes its temp file when this throws.
            if (this.raw(s.id, this.confined()) !== expect) throw changed;
          }
          fs.renameSync(tmp, file);
        },
      });
    } catch (e) {
      if (e === changed) return "changed";
      throw e;
    }
    return "written";
  }

  /** Every valid ask, oldest first; a file that breaks a rule is left out. */
  list(): Shot[] {
    const c = this.where();
    if (!c) return [];
    this.tighten(c);
    return listConfined(c)
      .filter((f) => /^[0-9a-f]{16}\.json$/.test(f))
      .map((f) => this.read(f.slice(0, -5), c))
      .filter((s): s is Shot => s !== null)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  get(id: string): Shot | null {
    return this.read(id);
  }

  /** Record an ask; throws {@link ShotRefused} (pending, cooldown, too-many, reason-*, store). */
  ask(input: { account: string; session: string; client: string; reason: string }): Shot {
    const reason = checkReason(input.reason);
    return this.locked(() => {
      const now = this.now();
      const all = this.list();
      const same = all.filter((s) => s.account === input.account && s.session === input.session);
      if (same.some((s) => waiting(s, now))) throw new ShotRefused("pending", "this session already asked; it waits for the person");
      if (same.some((s) => s.state === "dismissed" && Date.parse(s.decidedAt!) + SHOT_COOLDOWN_MS > now)) throw new ShotRefused("cooldown", "the person dismissed this session's last ask a moment ago");
      if (all.filter((s) => waiting(s, now)).length >= SHOTS_PENDING_MAX) throw new ShotRefused("too-many", `${SHOTS_PENDING_MAX} asks already wait for the person`);
      const s: Shot = {
        v: SHOT_SCHEMA,
        id: randomBytes(8).toString("hex"),
        account: input.account,
        session: input.session,
        client: /^[\w.-]{1,40}$/.test(input.client) ? input.client : "mcp",
        reason,
        createdAt: new Date(now).toISOString(),
        state: "pending",
      };
      if (this.write(s) !== "written") throw new ShotRefused("store", "the credential check is not working, so nothing was saved");
      return s;
    });
  }

  /**
   * The person's decision; the first one counts. An expired or already decided
   * ask is returned unchanged with `applied: false`. The lock can be taken over
   * once it looks stale, so the file is read again right before the rename: a
   * decision written in between wins, and this one is not applied.
   */
  decide(id: string, to: "answered" | "dismissed"): { shot: Shot; applied: boolean } {
    const missing = () => new Error(`no screenshot ask ${ID.test(id) ? id : "(not an id)"}`);
    return this.locked(() => {
      const raw = ID.test(id) ? this.raw(id) : null;
      const s = this.parse(id, raw);
      if (!s || raw === null) throw missing();
      if (!waiting(s, this.now())) return { shot: s, applied: false };
      const next: Shot = { ...s, state: to, decidedAt: new Date(this.now()).toISOString() };
      const w = this.write(next, raw);
      if (w === "refused") throw new Error("screenshot asks: the credential check is not working, so nothing was saved");
      if (w === "changed") {
        const now = this.read(id);
        if (!now) throw missing();
        return { shot: now, applied: false };
      }
      return { shot: next, applied: true };
    });
  }

  /** Delete asks seven days after their decision or their expiry, and temp files older than an hour; returns how many asks. */
  prune(): number {
    const cutoff = this.now() - PRUNE_AFTER_MS;
    let n = 0;
    this.locked(() => {
      const box = this.confined();
      // A folder swapped for a link since the check: delete nothing through it.
      for (const f of listConfined(box)) {
        if (!f.endsWith(".tmp")) continue;
        try {
          if (fs.lstatSync(path.join(box.dir, f)).mtimeMs < this.now() - TMP_AFTER_MS) removeConfined(box, f);
        } catch {
          // gone already
        }
      }
      for (const s of this.list()) {
        if (waiting(s, this.now())) continue;
        const end = s.decidedAt ? Date.parse(s.decidedAt) : Date.parse(s.createdAt) + SHOT_TTL_MS;
        if (end < cutoff) {
          if (removeConfined(box, `${s.id}.json`)) n++;
          else if (!stillConfined(box)) return;
        }
      }
    });
    return n;
  }
}
