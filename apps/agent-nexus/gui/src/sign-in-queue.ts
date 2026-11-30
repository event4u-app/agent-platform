/**
 * Sign-in windows one at a time per provider (road-to-a-profile-that-stays-its-own-account 5.3).
 * Two provider logins at once open two browser windows on one login page, and the
 * second one's callback can land in the first's sign-in. The window is the only
 * place that starts a sign-in here, so it keeps the queue: a running sign-in holds
 * its provider until its dialog closes; a second one asked for meanwhile waits and
 * opens when the first lets go.
 */

type Waiter = { account: string; start: () => void };

export class SignInQueue {
  private held = new Map<string, string>();
  private waiting = new Map<string, Waiter[]>();

  /** The account whose sign-in holds `provider`, or null. */
  holder(provider: string): string | null {
    return this.held.get(provider) ?? null;
  }

  /** A sign-in for `account` starts now. */
  hold(provider: string, account: string): void {
    this.held.set(provider, account);
  }

  /** Runs `start` at once when nothing else holds `provider`; otherwise queues it
   *  (once per account) and returns the account it waits for. */
  request(provider: string, account: string, start: () => void): string | null {
    const ahead = this.holder(provider);
    if (!ahead || ahead === account) {
      start();
      return null;
    }
    const list = this.waiting.get(provider) ?? [];
    if (!list.some((w) => w.account === account)) this.waiting.set(provider, [...list, { account, start }]);
    return ahead;
  }

  /** `account`'s sign-in is over (its dialog closed): the next one in line opens. */
  release(provider: string, account: string): void {
    if (this.held.get(provider) !== account) return;
    this.held.delete(provider);
    const [next, ...rest] = this.waiting.get(provider) ?? [];
    this.waiting.set(provider, rest);
    next?.start();
  }

  /** How many sign-ins wait for `provider`. */
  queued(provider: string): number {
    return this.waiting.get(provider)?.length ?? 0;
  }
}

/** The window's one queue. */
export const signInQueue = new SignInQueue();
