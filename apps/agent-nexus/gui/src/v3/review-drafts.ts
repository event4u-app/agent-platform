/** Review comments waiting to be sent (road-to-the-workbench-second-pass 3.1), held above the Review page so
 *  leaving it for the chat or terminal view and coming back keeps them. Keyed by session and checkout: one
 *  review never reads, edits or removes another's. They go when sent, when the person removes them, or with
 *  the window: nothing is written to disk. A send in flight is kept here too, so a page that is left and
 *  opened again during the wait neither sends the batch a second time nor lets its drafts change under it. */

import { useCallback, useSyncExternalStore } from "react";

import type { ReviewDraft } from "./review-prompt.js";

/** One review's send: the ids being sent (null when none is), and why the last one did not go. */
export interface ReviewSendState {
  sending: readonly string[] | null;
  error: string | null;
}

export interface ReviewDraftStore {
  list(sessionKey: string, repo: string | undefined): readonly ReviewDraft[];
  add(sessionKey: string, repo: string | undefined, d: Omit<ReviewDraft, "id">): string;
  /** A draft being sent does not change. */
  edit(sessionKey: string, repo: string | undefined, id: string, text: string): void;
  /** A draft being sent is not removed. */
  remove(sessionKey: string, repo: string | undefined, id: string): void;
  /** The drafts that were sent: only those, so one written while the send ran stays. */
  drop(sessionKey: string, repo: string | undefined, ids: readonly string[]): void;
  sendState(sessionKey: string, repo: string | undefined): ReviewSendState;
  /** Starts a send of `ids`; false while one is already in flight for this review. */
  begin(sessionKey: string, repo: string | undefined, ids: readonly string[]): boolean;
  /** Ends the send in flight: without `error` its drafts go, with one they stay, unlocked, and the reason is kept. */
  settle(sessionKey: string, repo: string | undefined, error?: string): void;
  /** A reason shown without a send (a prompt too long to go), or null to clear it. */
  setError(sessionKey: string, repo: string | undefined, error: string | null): void;
  subscribe(fn: () => void): () => void;
}

const EMPTY: readonly ReviewDraft[] = Object.freeze([]);
const IDLE: ReviewSendState = Object.freeze({ sending: null, error: null });
const ownerOf = (sessionKey: string, repo: string | undefined) => `${sessionKey}\u0000${repo ?? ""}`;

export function createReviewDrafts(): ReviewDraftStore {
  const byOwner = new Map<string, readonly ReviewDraft[]>();
  const sends = new Map<string, ReviewSendState>();
  const subs = new Set<() => void>();
  let next = 0;
  const changed = () => {
    for (const fn of subs) fn();
  };
  const set = (owner: string, list: readonly ReviewDraft[]) => {
    if (list.length === 0) byOwner.delete(owner);
    else byOwner.set(owner, list);
    changed();
  };
  const setSend = (owner: string, st: ReviewSendState) => {
    if (st.sending === null && st.error === null) sends.delete(owner);
    else sends.set(owner, st);
    changed();
  };
  const get = (owner: string) => byOwner.get(owner) ?? EMPTY;
  const sendOf = (owner: string) => sends.get(owner) ?? IDLE;
  const locked = (owner: string, id: string) => sendOf(owner).sending?.includes(id) ?? false;
  const drop = (owner: string, ids: readonly string[]) => {
    const gone = new Set(ids);
    const list = get(owner);
    if (list.some((d) => gone.has(d.id))) set(owner, list.filter((d) => !gone.has(d.id)));
  };
  return {
    list: (k, r) => get(ownerOf(k, r)),
    add(k, r, d) {
      const owner = ownerOf(k, r);
      const id = `d${++next}`;
      set(owner, [...get(owner), { ...d, id }]);
      return id;
    },
    edit(k, r, id, text) {
      const owner = ownerOf(k, r);
      const list = get(owner);
      if (!locked(owner, id) && list.some((d) => d.id === id)) set(owner, list.map((d) => (d.id === id ? { ...d, text } : d)));
    },
    remove(k, r, id) {
      const owner = ownerOf(k, r);
      const list = get(owner);
      if (!locked(owner, id) && list.some((d) => d.id === id)) set(owner, list.filter((d) => d.id !== id));
    },
    drop: (k, r, ids) => drop(ownerOf(k, r), ids),
    sendState: (k, r) => sendOf(ownerOf(k, r)),
    begin(k, r, ids) {
      const owner = ownerOf(k, r);
      if (sendOf(owner).sending) return false;
      setSend(owner, { sending: [...ids], error: null });
      return true;
    },
    settle(k, r, error) {
      const owner = ownerOf(k, r);
      const ids = sendOf(owner).sending;
      if (!ids) return;
      if (error === undefined) drop(owner, ids);
      setSend(owner, { sending: null, error: error ?? null });
    },
    setError(k, r, error) {
      const owner = ownerOf(k, r);
      const st = sendOf(owner);
      if (st.error !== error) setSend(owner, { sending: st.sending, error });
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
}

/** One review's drafts, re-rendered when they change. */
export function useReviewDrafts(store: ReviewDraftStore, sessionKey: string, repo: string | undefined): readonly ReviewDraft[] {
  const read = useCallback(() => store.list(sessionKey, repo), [store, sessionKey, repo]);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** One review's send in flight and its last error, re-rendered when they change. */
export function useReviewSendState(store: ReviewDraftStore, sessionKey: string, repo: string | undefined): ReviewSendState {
  const read = useCallback(() => store.sendState(sessionKey, repo), [store, sessionKey, repo]);
  return useSyncExternalStore(store.subscribe, read, read);
}

/** The main window's one store: its life is the window's, so leaving the review keeps a session's comments. */
export const windowReviewDrafts: ReviewDraftStore = createReviewDrafts();
