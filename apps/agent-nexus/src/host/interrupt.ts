/**
 * `agent-nexus host interrupt <session>` / `anx stop <session>`
 * (road-to-one-session-behind-every-door 1.3): stop the running turn of a session
 * Agent Nexus hosts, and keep the session. It presses the program's own interrupt
 * key, Esc, which Claude Code (2.1.332) and Codex (0.172.0) both name on the screen
 * while a turn runs ("esc to interrupt"); Antigravity names none, so it is refused.
 *
 * Esc is pressed only while that hint shows and no menu does, both searched by the
 * tmux server in the same command as the key (InputLeases.pressInterrupt). At an open
 * permission prompt or question Esc would answer it, so it is refused there: the
 * prompt is answered in its window (council 2026-12-15, both seats: refuse). Between
 * turns nothing is pressed. It takes the input lease like any other key into the
 * window, so it is refused while someone else types there; that person has Esc.
 */

import { runtimeOfKey } from "../hosted-state.js";
import { PROVIDER_CAPABILITIES } from "../protocol/provider-capabilities.js";
import { ROOT } from "../profiles.js";
import type { RuntimeOf } from "../commands/continue.js";
import { LeaseHeld, TypeFailed, type Holder, type InputLeases } from "./lease.js";
import type { TmuxHost } from "./tmux-host.js";

/** The hint a program shows while a turn runs and Esc stops it. */
export const INTERRUPT_MARKER = /esc to interrupt/i;
/** The same hint for the tmux server's search (POSIX ERE, no `,` `}` `#` or `'`). */
const SERVER_HINT = "[Ee][Ss][Cc] to interrupt";
/** How long to watch for the hint to go after the key, by default. */
export const INTERRUPT_SETTLE_MS = 2_000;

export type InterruptStatus = "interrupted" | "pressed" | "refused";
export type InterruptCode = "not_offered" | "not_running" | "waiting" | "lease_held";

/** One line per call, `--json`. */
export interface InterruptResult {
  v: 1;
  op: "interrupt";
  key: string;
  via: "host" | null;
  status: InterruptStatus;
  reason: string;
  code?: InterruptCode;
}

/** The tmux key that interrupts a provider's running turn; null where none is known. */
export function interruptKeyOf(provider: string): string | null {
  // Both providers that can name the key use Esc; the record says which can.
  return Object.hasOwn(PROVIDER_CAPABILITIES, provider) && PROVIDER_CAPABILITIES[provider as keyof typeof PROVIDER_CAPABILITIES].interrupt ? "Escape" : null;
}

/** 0 when the key was pressed, 1 when it was refused. */
export function interruptExit(status: InterruptStatus): 0 | 1 {
  return status === "refused" ? 1 : 0;
}

export interface InterruptOptions {
  /** Read the state with this instead of the session's own files. */
  runtimeOf?: RuntimeOf;
  /** How long to watch the screen for the hint to go; default {@link INTERRUPT_SETTLE_MS}. */
  settleMs?: number;
}

/** Where nothing is hosted (no tmux: Windows, ephemeral hosting) the answer is a refusal; else `run`'s. */
export function interruptHere(mode: "persistent" | "ephemeral", key: string, run: () => InterruptResult): InterruptResult {
  if (mode === "persistent") return run();
  return { v: 1, op: "interrupt", key, via: null, status: "refused", code: "not_offered", reason: "nothing is hosted here (no tmux): stop the turn in its own window" };
}

const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Interrupt the running turn of hosted session `key` as `holder`. Never throws for a refusal. */
export function interruptHosted(host: TmuxHost, leases: InputLeases, key: string, holder: Holder, o: InterruptOptions = {}): InterruptResult {
  const refused = (code: InterruptCode | undefined, reason: string, via: "host" | null = "host"): InterruptResult => ({ v: 1, op: "interrupt", key, via, status: "refused", reason, ...(code ? { code } : {}) });
  const provider = key.split("/")[0] ?? "";
  const keyName = interruptKeyOf(provider);
  if (!keyName) return refused("not_offered", `${provider || key} has no known interrupt key; stop the turn in its window (agent-nexus host attach ${key})`, null);
  if (!host.windowOf(key)) return refused("not_offered", `${key} is not hosted by Agent Nexus; interrupt it in its own window`, null);

  const read = o.runtimeOf ?? ((k: string) => runtimeOfKey(k, { root: host.root ?? ROOT, host }));
  let wait: ReturnType<RuntimeOf> = null;
  try {
    wait = read(key);
  } catch {
    wait = null;
  }
  if (wait?.state.state === "needs-you") return refused("waiting", `${key} waits for you at ${wait.waitsFor ?? "a prompt or a question"}; nothing was pressed, since Esc there would answer it. Answer or deny it in its window`);
  if (wait?.state.state === "idle") return refused("not_running", `no turn is running in ${key}; nothing was pressed`);

  try {
    leases.acquire(key, holder);
  } catch (err) {
    if (err instanceof LeaseHeld) return refused("lease_held", `${key} is being typed into by ${err.lease.holder.kind}; interrupt it there with Esc`);
    throw err;
  }
  let pressed: ReturnType<InputLeases["pressInterrupt"]>;
  try {
    pressed = leases.pressInterrupt(host, key, holder, keyName, SERVER_HINT);
  } catch (err) {
    if (err instanceof TypeFailed) return refused(undefined, err.message);
    throw err;
  } finally {
    leases.release(key, holder);
  }
  if (pressed === "menu") return refused("waiting", `${key} waits for an answer (a permission or a question); nothing was pressed, since Esc there would answer it. Answer or deny it in its window`);
  if (pressed === "no-hint") return refused("not_running", `no turn is running in ${key} (its window shows no "esc to interrupt"); nothing was pressed`);

  const until = Date.now() + (o.settleMs ?? INTERRUPT_SETTLE_MS);
  // The visible screen only, as the server's search above: the hint stays in the scrollback.
  const visible = (): string | null => {
    const window = host.windowOf(key);
    const r = window ? host.run(["capture-pane", "-p", "-J", "-t", window]) : null;
    return r?.ok ? r.out : null;
  };
  for (;;) {
    const screen = visible();
    if (screen !== null && !INTERRUPT_MARKER.test(screen)) return { v: 1, op: "interrupt", key, via: "host", status: "interrupted", reason: `the turn in ${key} was interrupted; the session keeps running` };
    if (Date.now() >= until) break;
    nap(100);
  }
  return { v: 1, op: "interrupt", key, via: "host", status: "pressed", reason: `Esc was pressed in ${key}, but its window still shows "esc to interrupt"; the turn may still be ending` };
}
