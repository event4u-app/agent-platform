/**
 * `agent-nexus continue <session-key> [--text "…"]` — type one message into a
 * session Agent Nexus hosts, so it carries on by itself after its account was
 * switched at a limit (rebind keeps the conversation; Claude adopts the new
 * login with its next message). Through the input lease, so it is refused while
 * someone else types there; never into a terminal Agent Nexus does not host.
 *
 * Never into a session that waits for the person (defect G2): at a permission
 * prompt or a question, Enter picks the selected option. Only `send --answer`
 * may type there, as the person's own answer; the daemon, `continue` and the CI
 * fix go through {@link continueInto}, which cannot, and `compact` through
 * {@link waitGate}. The state is read again right before Enter.
 */

import { ROOT, die } from "../profiles.js";
import { InputLeases, LeaseHeld, type Holder } from "../host/lease.js";
import { TmuxHost } from "../host/tmux-host.js";
import { runtimeOfKey, type HostedWait } from "../hosted-state.js";

/** What a session is told after its account was switched. */
export const CONTINUE_TEXT = "Continue where you left off.";

/** The session's runtime state, or null when it cannot be told; tests pass a stub. */
export type RuntimeOf = (key: string) => HostedWait | null;

/** The session waits for the person: nothing was typed. */
export class SessionWaits extends Error {}

export interface TypeOptions {
  /** Read the state with this instead of the session's own files. */
  runtimeOf?: RuntimeOf;
  /** The text is the person's own answer to what the session waits for (`send --answer` only). */
  answer?: true;
}

/**
 * The state check every typing of text + Enter runs (G2): throws {@link SessionWaits} while
 * the session waits for the person. Run before the lease is taken and again through the
 * lease's `check`, after its wait for quiet and right before Enter.
 */
export function waitGate(host: Pick<TmuxHost, "root" | "record">, key: string, runtimeOf?: RuntimeOf): () => void {
  const read = runtimeOf ?? ((k: string) => runtimeOfKey(k, { root: host.root ?? ROOT, host }));
  return () => {
    const wait = stateOf(read, key);
    if (wait?.state.state === "needs-you")
      throw new SessionWaits(`${key} waits for you at ${wait.waitsFor ?? "a prompt or a question"}; nothing was typed, since Enter there would pick an option. Answer it in its window`);
  };
}

/** Type `text` + Enter into a hosted session as `holder`, taking and releasing
 *  the input lease. Throws a sentence a person can act on. */
export function typeIntoHosted(host: TmuxHost, leases: InputLeases, key: string, holder: Holder, text: string, o: TypeOptions = {}): void {
  if (!host.windowOf(key)) throw new Error(`${key} is not hosted by Agent Nexus — type one message in its own terminal to continue it`);
  const check = o.answer ? undefined : waitGate(host, key, o.runtimeOf);
  check?.();
  try {
    leases.acquire(key, holder);
  } catch (err) {
    if (err instanceof LeaseHeld) throw new Error(`${key} is being typed into by ${err.lease.holder.kind}; wait, or hand the input over there`);
    throw err;
  }
  try {
    leases.type(host, key, holder, text, { enter: true, ...(check ? { check } : {}) });
  } finally {
    leases.release(key, holder);
  }
}

/**
 * The state, or null where it cannot be read. Unknown types as before: a session
 * whose files are missing or unreadable (Windows, an older Claude, a Codex window
 * that never reported) must not lose `continue` altogether; the lease's own menu
 * check (lease.ts) still refuses a prompt it can see on the screen.
 */
function stateOf(runtimeOf: RuntimeOf, key: string): HostedWait | null {
  try {
    return runtimeOf(key);
  } catch {
    return null;
  }
}

/** {@link typeIntoHosted} for everything that types on its own: never an answer to a waiting prompt. */
export function continueInto(host: TmuxHost, leases: InputLeases, key: string, holder: Holder, text: string, o: { runtimeOf?: RuntimeOf } = {}): void {
  typeIntoHosted(host, leases, key, holder, text, o.runtimeOf ? { runtimeOf: o.runtimeOf } : {});
}

export function cmdContinue(key: string | undefined, text: string | undefined): void {
  if (!key || !/^(claude|codex|antigravity)\/[^/]+\/[^/]+$/.test(key)) die("usage: agent-nexus continue <provider/account/session-id> [--text \"…\"]");
  if (!TmuxHost.available()) die("tmux is not available here — Agent Nexus hosts no sessions to type into");
  const body = text?.trim() ? text : CONTINUE_TEXT;
  try {
    continueInto(new TmuxHost(ROOT), new InputLeases(ROOT), key, { id: `cli-${process.pid}`, pid: process.pid, kind: "cli" }, body);
  } catch (err) {
    die((err as Error).message);
  }
  console.log(`Sent to ${key}: ${body}`);
}
