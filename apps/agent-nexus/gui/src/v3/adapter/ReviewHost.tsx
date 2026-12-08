/** The Review page of one session on real data: `diff --json` per scope,
 *  re-read after every action, when the window comes back while idle and, while a turn may change files,
 *  a few seconds after the last read settled; actions go to the CLI. Line comments collect here as drafts
 *  of this session and checkout and go to the agent as one prompt. It opens on Uncommitted, the files the
 *  Summary and Changes counts count. */

import { useCallback, useEffect, useRef, useState } from "react";

import * as ipc from "../../ipc.js";
import { t, tp } from "../../i18n/index.js";
import { Review, type ReviewCompare, type ReviewFocus } from "../review.js";
import { reviewPrompt, singleLineFor, type ReviewSendTarget } from "../review-prompt.js";
import { createReviewDrafts, useReviewDrafts, useReviewSendState, type ReviewDraftStore } from "../review-drafts.js";
import { NOTICE_SLOW_MS, noticeSource } from "./engine-notices.js";

export const REVIEW_POLL_MS = 5000;
/** A focus and a visibility change arrive together when the window comes back: one read for both. */
const FOCUS_COALESCE_MS = 1000;

/** The reads and actions the page uses. `sessionReview` takes a base for Branch vs main (3.2) as its fifth argument. */
export type ReviewIo = Pick<typeof ipc, "reviewAct" | "reviewUndo" | "reviewCommit"> & {
  sessionReview: (key: string, scope: ipc.ReviewScope, since?: string, repo?: string, base?: string) => Promise<ipc.ReviewJson>;
};

export interface ReviewHostProps {
  sessionKey: string;
  title: string;
  running: boolean;
  /** Delivers the collected comments as one prompt; absent where nothing can reach the session. */
  send?: (text: string) => Promise<void>;
  /** Where `send` delivers: the chat queues, a terminal gets the prompt typed on one line, the clipboard waits for the person. */
  sendTarget?: ReviewSendTarget;
  agentReview?: () => void;
  toast: (t: { tone: "ok" | "alert" | "info"; text: string }) => void;
  askMessage: (onSubmit: (message: string) => void) => void;
  /** Absent when the session already has an open PR. */
  createPr?: () => void;
  /** Opens the one Ship sheet (commit, push and PR). */
  ship?: () => void;
  /** The latest open of the review (and the file it was opened at); each new one goes back to Uncommitted. */
  focus?: ReviewFocus;
  /** One checkout of a session that reaches several (road-to-projects-that-know-their-repositories 4.2): every read
   *  and action names it (`--repo`). Absent: the session's one checkout, the calls exactly as before. */
  repo?: string;
  io?: ReviewIo;
  /** Where the drafts are kept: the window's one store keeps them across leaving and reopening the review;
   *  absent, they live as long as this page. */
  drafts?: ReviewDraftStore;
}

/** `baseDefault`: the base the CLI uses without `--base` (null: no main line); undefined from a CLI that does not say, where the first candidate is it. */
type Data = { key: string; scope: ipc.ReviewScope; base: string | null; files: ipc.ReviewFileJson[]; shared: string[]; compare: ReviewCompare | undefined; bases: string[]; baseDefault: string | null | undefined };

export function ReviewHost({ sessionKey, title, running, send, sendTarget = "chat", agentReview, toast, askMessage, createPr, ship, focus, repo, io = ipc, drafts: store }: ReviewHostProps) {
  const [scope, setScopeState] = useState<ipc.ReviewScope>("uncommitted");
  /** This session's and checkout's own: drafts, a picked base and a send error never reach another one. */
  const owner = `${sessionKey}\u0000${repo ?? ""}`;
  /** Branch vs main against another candidate base; any scope change goes back to the default. */
  const [baseSel, setBaseSel] = useState<{ owner: string; ref: string } | null>(null);
  const base = scope === "worktree" && baseSel?.owner === owner ? baseSel.ref : null;
  const setScope = useCallback((s: ipc.ReviewScope) => {
    setBaseSel(null);
    setScopeState(s);
  }, []);
  /** What was read, and for which session, scope and base: shown, and acted on, only while all still match. */
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [undoable, setUndoable] = useState(false);
  const [n, setN] = useState(0);
  /** Counts reads that settled: the next poll is timed from the last one, so a slow read is never cut off by the next. */
  const [settled, setSettled] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  /** What the shown review was read at, per scope: a poll that finds it unchanged reads nothing more. */
  const seen = useRef<{ key: string; scope: ipc.ReviewScope; base: string | null; fingerprint: string } | null>(null);
  const polled = useRef(false);

  // Undo puts back this session's last discard; another session's offer is not this one's.
  useEffect(() => setUndoable(false), [sessionKey]);

  // Every later open from a count lands on the files that count counts, read fresh.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) return void (mounted.current = true);
    setScope("uncommitted");
    reload();
  }, [focus?.seq, reload, setScope]);

  useEffect(() => {
    let alive = true;
    const poll = polled.current;
    polled.current = false;
    const since = poll && seen.current?.key === sessionKey && seen.current.scope === scope && seen.current.base === base ? seen.current.fingerprint : undefined;
    if (!poll) setLoading(true);
    // Trailing arguments only as far as one is given, so a call without them stays exactly as before.
    const args: [string, ipc.ReviewScope, string?, string?, string?] = [sessionKey, scope];
    if (since || repo || base) args.push(since);
    if (repo || base) args.push(repo);
    if (base) args.push(base);
    io.sessionReview(...args)
      .then((r) => {
        if (!alive) return;
        setError(null);
        if (r.unchanged) return;
        seen.current = r.fingerprint ? { key: sessionKey, scope, base, fingerprint: r.fingerprint } : null;
        const bases = (r as { bases?: unknown }).bases;
        setData({
          key: sessionKey,
          scope,
          base,
          files: r.files,
          shared: r.shared,
          compare: { ref: r.baseRef, sha: r.base, note: r.note, omitted: r.omitted, more: r.more },
          bases: Array.isArray(bases) ? bases.filter((b): b is string => typeof b === "string") : [],
          baseDefault: r.baseDefault,
        });
      })
      .catch((e: unknown) => {
        if (!alive) return;
        seen.current = null;
        setData(null);
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        setSettled((x) => x + 1);
      });
    return () => {
      alive = false;
    };
  }, [sessionKey, scope, base, n, io, repo]);

  // A session event may have changed files (views-that-are-told 2.3): read at once; with the
  // engine's watch held the running poll waits a minute instead of a few seconds.
  const [watching, setWatching] = useState(() => noticeSource().watching());
  useEffect(() => {
    const src = noticeSource();
    setWatching(src.watching());
    const unstatus = src.onStatus(setWatching);
    const unsub = src.subscribe(["sessions"], () => {
      polled.current = true;
      reload();
    });
    return () => (unstatus(), unsub());
  }, [reload]);
  useEffect(() => {
    if (!running) return;
    const id = setTimeout(
      () => {
        polled.current = true;
        reload();
      },
      watching ? Math.max(REVIEW_POLL_MS, NOTICE_SLOW_MS) : REVIEW_POLL_MS,
    );
    return () => clearTimeout(id);
  }, [running, reload, settled, watching]);

  // An idle review re-reads when the window comes back (3.3): the poll path, so an unchanged review costs one cheap read.
  // While a turn runs the poll above already reads.
  const runningRef = useRef(running);
  runningRef.current = running;
  useEffect(() => {
    let last = 0;
    const back = () => {
      if (runningRef.current || document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - last < FOCUS_COALESCE_MS) return;
      last = now;
      polled.current = true;
      reload();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => (window.removeEventListener("focus", back), document.removeEventListener("visibilitychange", back));
  }, [reload]);

  // Line comments (3.1): drafts of this session and checkout, sent together as one prompt.
  const [ownStore] = useState(createReviewDrafts);
  const drafts = store ?? ownStore;
  const mine = useReviewDrafts(drafts, sessionKey, repo);
  // In the store, not this page: leaving and reopening the review during the wait neither sends twice nor unlocks the drafts.
  const sendState = useReviewSendState(drafts, sessionKey, repo);
  const sendDrafts = () => {
    if (!send) return;
    const batch = mine;
    const at = { key: sessionKey, repo };
    const r = reviewPrompt(batch, { singleLine: singleLineFor(sendTarget) });
    if (!r.ok) {
      if (r.reason === "too-long") drafts.setError(at.key, at.repo, t("review.tooLong", { length: r.length, max: r.max }));
      return;
    }
    if (!drafts.begin(at.key, at.repo, batch.map((d) => d.id))) return;
    send(r.text)
      .then(() => {
        drafts.settle(at.key, at.repo);
        // The clipboard says so itself.
        if (sendTarget !== "clipboard") toast({ tone: "ok", text: tp("review.sent", r.count) });
      })
      .catch((e: unknown) => drafts.settle(at.key, at.repo, t("review.sendFailed", { reason: e instanceof Error ? e.message : String(e) })));
  };

  const run = (p: Promise<string>, after?: () => void) =>
    p
      .then((done) => {
        if (done) toast({ tone: "ok", text: done.charAt(0).toUpperCase() + done.slice(1) });
        after?.();
        reload();
      })
      .catch((e: unknown) => {
        toast({ tone: "alert", text: e instanceof Error ? e.message : String(e) });
        reload();
      });

  // A read of another session or scope (a tab or scope switch still loading) is neither shown nor acted on.
  const shown = data && data.key === sessionKey && data.scope === scope && data.base === base ? data : null;
  /** A whole-file action carries the file's hash as shown; a hunk action its hunk. */
  const fileHash = (file: string, hunk?: string) => (hunk ? undefined : shown?.files.find((f) => f.path === file)?.hash);
  const ready = !!shown && !loading;
  // With a checkout, every action names it; without, the calls stay as they were.
  const reviewAct = (action: "stage" | "unstage" | "discard", file: string, hunk?: string) =>
    repo ? io.reviewAct(sessionKey, action, file, hunk, fileHash(file, hunk), repo) : io.reviewAct(sessionKey, action, file, hunk, fileHash(file, hunk));
  const guard =
    <A extends unknown[]>(f: (...a: A) => void) =>
    (...a: A) => {
      if (ready) f(...a);
    };

  return (
    <Review
      title={title}
      scope={scope}
      files={shown?.files ?? []}
      shared={shown?.shared ?? []}
      compare={shown?.compare}
      running={running}
      ready={ready}
      loading={loading || !shown}
      error={error}
      undoable={undoable}
      focus={focus}
      bases={shown?.bases}
      baseDefault={shown?.baseDefault}
      base={base}
      comments={
        send
          ? {
              drafts: mine,
              target: sendTarget,
              sending: !!sendState.sending,
              locked: sendState.sending ?? undefined,
              error: sendState.error,
              add: (file, line, text, side) => void drafts.add(sessionKey, repo, { file, line, text, ...(side ? { side } : {}), ...(repo ? { checkout: repo } : {}) }),
              edit: (id, text) => drafts.edit(sessionKey, repo, id, text),
              remove: (id) => drafts.remove(sessionKey, repo, id),
              send: sendDrafts,
            }
          : undefined
      }
      on={{
        setScope,
        // Picking the CLI's default is no pick: the call stays the default one. Without a main line there is no
        // default, so every pick goes as --base; a CLI that does not say has its first candidate as the default.
        setBase: (ref: string) => {
          const dflt = shown?.baseDefault === undefined ? shown?.bases[0] : shown.baseDefault;
          setBaseSel(ref === dflt ? null : { owner, ref });
        },
        stage: guard((file: string, hunk?: string) => void run(reviewAct("stage", file, hunk))),
        unstage: guard((file: string, hunk?: string) => void run(reviewAct("unstage", file, hunk))),
        discard: guard((file: string, hunk?: string) => void run(reviewAct("discard", file, hunk), () => setUndoable(true))),
        undo: guard(() => void run(repo ? io.reviewUndo(sessionKey, repo) : io.reviewUndo(sessionKey), () => setUndoable(false))),
        commit: guard(() => askMessage((message) => void run((repo ? io.reviewCommit(sessionKey, message, repo) : io.reviewCommit(sessionKey, message)).then((sha) => `committed ${sha}`)))),
        createPr: createPr && guard(createPr),
        ship: ship && guard(ship),
        agentReview: agentReview && guard(agentReview),
      }}
    />
  );
}
