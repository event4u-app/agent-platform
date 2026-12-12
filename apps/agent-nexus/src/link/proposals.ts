/**
 * Proposals (docs/contracts/mcp.md § Proposals): a tier-1 MCP caller asks the person to start a session or to
 * send a message. A proposal does nothing by itself. It waits under "Needs
 * you" until the person accepts or declines it in the app or the CLI; accepted,
 * it runs the ordinary start or send path, labelled as MCP input. No MCP tool
 * decides a proposal (the never class): `decide` has no caller in src/link/mcp.ts.
 *
 * One file per proposal under `<root>/mcp/proposals/`, written whole under one
 * directory lock. The text is someone else's: a credential refuses the
 * proposal at intake (refuseSecrets), and it is capped, never cut — a cut prompt
 * says something its author did not.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { TurnInput } from "../approvals.js";
import { confineDir, stillConfined, writeConfined, type ConfinedDir } from "../plain-dir.js";
import { existingConfined, listConfined, readConfinedText, removeConfined, withConfinedLock } from "../plain-read.js";
import { ROOT } from "../profiles.js";
import { cleanJson, refuseSecrets } from "../store-guard.js";

export const PROPOSAL_SCHEMA = 1;
/** A proposal nobody answered in this time is expired and never carried out. */
export const PROPOSAL_TTL_MS = 24 * 3_600_000;
export const PROPOSAL_TEXT_MAX = 4000;
/** At most this many wait at once: one caller cannot flood the person's queue. */
export const PROPOSALS_PENDING_MAX = 20;
export const PROPOSALS_STORE = "mcp-proposals";
const PRUNE_AFTER_MS = 7 * 24 * 3_600_000;
const CWD_MAX = 1024;

/** How an accepted proposal's turn is labelled: MCP input, never the owner's typed words. */
export const MCP_INPUT: TurnInput = Object.freeze({ mode: "mcp", seen: false }) as TurnInput;

export type ProposalState = "pending" | "accepted" | "declined" | "expired";
export type StartWhat = { kind: "start"; cwd: string; account: string | null; prompt: string };
export type MessageWhat = { kind: "message"; session: string; text: string };
export type ProposalWhat = StartWhat | MessageWhat;

export interface ProposalOutcome {
  ok: boolean;
  /** Agent Nexus's own words about what happened, or a child command's error line. */
  detail: string;
  /** The session a start made. */
  session?: string;
}

export interface Proposal {
  v: typeof PROPOSAL_SCHEMA;
  id: string;
  origin: "mcp";
  /** `clientInfo.name` as the caller named itself; never proof of who it is. */
  client: string;
  createdAt: string;
  expiresAt: string;
  state: ProposalState;
  what: ProposalWhat;
  decision?: { kind: "accept" | "decline"; by: string; at: string };
  outcome?: ProposalOutcome & { at: string };
}

/** What carries out an accepted proposal: the ordinary start and send paths. */
export interface ProposalExec {
  start(p: StartWhat, input: TurnInput): Promise<ProposalOutcome>;
  send(p: MessageWhat, input: TurnInput): Promise<ProposalOutcome>;
}

const ID = /^[0-9a-f]{16}$/;
export const ACCOUNT = /^(claude|codex)\/[A-Za-z0-9][\w.-]{0,63}$/;
export const SESSION_KEY = /^(claude|codex)\/[A-Za-z0-9][\w.-]{0,63}\/[\w.-]{1,128}$/;
// C0 controls other than tab, newline and carriage return, DEL and C1: a terminal would run them.
export const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

function text(v: unknown, field: string): string {
  if (typeof v !== "string" || !v.trim()) throw new Error(`"${field}" is required`);
  if (v.length > PROPOSAL_TEXT_MAX) throw new Error(`"${field}" is too long (at most ${PROPOSAL_TEXT_MAX} characters)`);
  if (CONTROL.test(v)) throw new Error(`"${field}" holds a control character`);
  refuseSecrets(PROPOSALS_STORE, v);
  return v;
}

/** The proposal a tool call's arguments describe; throws a sentence naming the bad field. Checks the shape only. */
export function parseProposal(args: Record<string, unknown>): ProposalWhat {
  if (args.kind === "start") {
    const cwd = args.cwd;
    if (typeof cwd !== "string" || !path.isAbsolute(cwd) || cwd.length > CWD_MAX || CONTROL.test(cwd)) throw new Error(`"cwd" is an absolute folder`);
    let real: string;
    try {
      real = fs.realpathSync(cwd);
      if (!fs.statSync(real).isDirectory()) throw new Error("no");
    } catch {
      throw new Error(`"cwd": ${cwd} is not a folder`);
    }
    const account = args.account === undefined || args.account === null || args.account === "" ? null : args.account;
    if (account !== null && (typeof account !== "string" || !ACCOUNT.test(account))) throw new Error(`"account" is provider/name (claude/work)`);
    return { kind: "start", cwd: real, account, prompt: text(args.prompt, "prompt") };
  }
  if (args.kind === "message") {
    if (typeof args.session !== "string" || !SESSION_KEY.test(args.session)) throw new Error(`"session" is provider/account/sessionId`);
    return { kind: "message", session: args.session, text: text(args.text, "text") };
  }
  throw new Error(`"kind" is start or message`);
}

/** What a caller sees of its proposal: the state and the outcome, not the text back. */
export function receipt(p: Proposal): Record<string, unknown> {
  return {
    id: p.id,
    state: p.state,
    kind: p.what.kind,
    origin: p.origin,
    client: p.client,
    createdAt: p.createdAt,
    expiresAt: p.expiresAt,
    ...(p.decision ? { decidedAt: p.decision.at } : {}),
    ...(p.outcome ? { outcome: { ok: p.outcome.ok, detail: p.outcome.detail, ...(p.outcome.session ? { session: p.outcome.session } : {}) } } : {}),
  };
}

export const proposalsDir = (root: string = ROOT): string => path.join(root, "mcp", "proposals");

/**
 * The store folder `dir`, checked to be reached through no link: every folder
 * below the state root when it lies there (the stores' own place), otherwise
 * the folder itself below its parent.
 */
export function confineStore(dir: string, what: string): ConfinedDir {
  const [root, parts] = storeParts(dir);
  return confineDir(root, parts, storeMessage(what));
}

/**
 * `confineStore` without making anything: the store folder as it stands, or
 * null when it is missing or reached through a link (nothing is read there).
 */
export function existingStore(dir: string, what: string): ConfinedDir | null {
  const [root, parts] = storeParts(dir);
  return existingConfined(root, parts, storeMessage(what));
}

const storeMessage = (what: string) => (d: string, real: string) => `${d} is a symlink; ${what} are written only inside ${real}`;

/** Below the state root: every folder from the root down is checked; elsewhere the folder itself below its parent. */
function storeParts(dir: string): [string, string[]] {
  const rel = path.relative(path.resolve(ROOT), path.resolve(dir));
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return [ROOT, rel.split(path.sep)];
  return [path.dirname(path.resolve(dir)), [path.basename(dir)]];
}

/** A proposal is a few kilobytes; a file far larger is not one this store wrote. */
// The writer bounds no field of an outcome; the cap only stops a planted huge file, far above any record written here.
const PROPOSAL_FILE_MAX = 64 * 1024 * 1024;

export class ProposalStore {
  constructor(
    private readonly dir: string = proposalsDir(),
    private readonly now: () => number = Date.now,
  ) {}

  /** The checked folder while the lock is held; every write and delete goes through it. */
  private box: ConfinedDir | null = null;

  private locked<T>(fn: () => T): T {
    const box = confineStore(this.dir, "proposals");
    // `<box.dir>/proposals.lock`, the name older processes take too; released only while it is still this one.
    return withConfinedLock(box, "proposals", () => {
      this.box = box;
      try {
        return fn();
      } finally {
        this.box = null;
      }
    });
  }

  private confined(): ConfinedDir {
    if (!this.box) throw new Error("proposals: a write outside the store lock");
    return this.box;
  }

  /** The folder reads go through: the one held under the lock, else the store as it stands (null: nothing to read). */
  private where(): ConfinedDir | null {
    return this.box ?? existingStore(this.dir, "proposals");
  }

  private read(id: string, c: ConfinedDir | null = this.where()): Proposal | null {
    if (!ID.test(id) || !c) return null;
    const raw = readConfinedText(c, `${id}.json`, PROPOSAL_FILE_MAX);
    if (raw === null) return null;
    try {
      const p = JSON.parse(raw);
      return p && p.v === PROPOSAL_SCHEMA && p.id === id ? (p as Proposal) : null;
    } catch {
      return null;
    }
  }

  private write(p: Proposal): boolean {
    const clean = cleanJson(PROPOSALS_STORE, p);
    if (clean === null) return false;
    writeConfined(this.confined(), `${p.id}.json`, JSON.stringify(clean, null, 2) + "\n");
    return true;
  }

  /** Expiry is computed on read and never written: reading the store changes nothing. */
  private settle(p: Proposal): Proposal {
    return p.state === "pending" && Date.parse(p.expiresAt) <= this.now() ? { ...p, state: "expired" } : p;
  }

  private all(): Proposal[] {
    const c = this.where();
    if (!c) return [];
    return listConfined(c)
      .filter((f) => /^[0-9a-f]{16}\.json$/.test(f))
      .map((f) => this.read(f.slice(0, -5), c))
      .filter((p): p is Proposal => p !== null)
      .map((p) => this.settle(p))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  /** Record a proposal; throws a sentence when it cannot wait (the pending cap, the guard down). */
  propose(input: { client: string; what: ProposalWhat }): Proposal {
    return this.locked(() => {
      if (this.all().filter((p) => p.state === "pending").length >= PROPOSALS_PENDING_MAX) throw new Error(`${PROPOSALS_PENDING_MAX} proposals are already waiting for the person; try again when they have answered`);
      const now = this.now();
      const p: Proposal = {
        v: PROPOSAL_SCHEMA,
        id: randomBytes(8).toString("hex"),
        origin: "mcp",
        client: input.client,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + PROPOSAL_TTL_MS).toISOString(),
        state: "pending",
        what: input.what,
      };
      if (!this.write(p)) throw new Error("proposals: the credential check is not working, so nothing was saved");
      return p;
    });
  }

  get(id: string): Proposal | null {
    const p = this.read(id);
    return p ? this.settle(p) : null;
  }

  list(): Proposal[] {
    return this.all();
  }

  /** The person's decision; applied only while pending. The first decision counts. */
  decide(id: string, kind: "accept" | "decline", by: string): { proposal: Proposal; applied: boolean } {
    return this.locked(() => {
      const found = this.read(id);
      if (!found) throw new Error(`no proposal ${id}`);
      const p = this.settle(found);
      if (p.state !== "pending") return { proposal: p, applied: false };
      const next: Proposal = { ...p, state: kind === "accept" ? "accepted" : "declined", decision: { kind, by, at: new Date(this.now()).toISOString() } };
      if (!this.write(next)) throw new Error("proposals: the credential check is not working, so nothing was saved");
      return { proposal: next, applied: true };
    });
  }

  /** What carrying out an accepted proposal did; once. */
  finish(id: string, o: ProposalOutcome): Proposal | null {
    return this.locked(() => {
      const p = this.read(id);
      if (!p || p.state !== "accepted" || p.outcome) return null;
      const next: Proposal = { ...p, outcome: { ok: o.ok, detail: o.detail, ...(o.session ? { session: o.session } : {}), at: new Date(this.now()).toISOString() } };
      return this.write(next) ? next : null;
    });
  }

  /** Delete answered and expired proposals older than seven days; returns how many. */
  prune(): number {
    const cutoff = this.now() - PRUNE_AFTER_MS;
    let n = 0;
    this.locked(() => {
      for (const p of this.all()) {
        if (p.state === "pending") continue;
        if (Date.parse(p.outcome?.at ?? p.decision?.at ?? p.expiresAt) < cutoff) {
          // A folder swapped for a link since the check: delete nothing through it.
          const box = this.confined();
          if (removeConfined(box, `${p.id}.json`)) n++;
          else if (!stillConfined(box)) return;
        }
      }
    });
    return n;
  }
}

/**
 * The person decides (the CLI or the app, never MCP). Accept runs the proposal
 * once, through `exec`, labelled {@link MCP_INPUT}; a failure is recorded, never
 * retried. A decision on a proposal that is no longer pending changes nothing.
 */
export async function decideProposal(store: ProposalStore, id: string, kind: "accept" | "decline", by: string, exec: ProposalExec): Promise<Proposal> {
  try {
    return await decideOnce(store, id, kind, by, exec);
  } finally {
    // The person's decision is the one writing moment that is never an MCP read.
    store.prune();
  }
}

async function decideOnce(store: ProposalStore, id: string, kind: "accept" | "decline", by: string, exec: ProposalExec): Promise<Proposal> {
  const { proposal, applied } = store.decide(id, kind, by);
  if (!applied || kind === "decline") return proposal;
  let outcome: ProposalOutcome;
  try {
    outcome = proposal.what.kind === "start" ? await exec.start(proposal.what, MCP_INPUT) : await exec.send(proposal.what, MCP_INPUT);
  } catch (e) {
    outcome = { ok: false, detail: (e as Error).message };
  }
  return store.finish(id, outcome) ?? { ...proposal, outcome: { ...outcome, at: new Date().toISOString() } };
}
