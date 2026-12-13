/**
 * The tray's running environments (road-to-environments-started-from-nexus 3.1): address (copy), time left, extend
 * by one step, stop. The tray is its own webview and cannot share the window's reading (adapter/environments.tsx),
 * and Nexus keeps nothing about an environment, so the tray reads `status --json` itself — once each time it is
 * shown and after each extend or stop, never on a timer. It never names itself a surface: the popover is open for
 * seconds, and a surface counts as open for 3 minutes (AE contract § Warnings), which would hold back the product's
 * own desktop notice while nobody looks at the tray.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Copy, Plus, Link2Off, Share2, Square } from "lucide-react";
import { RUNNING_STATES, ShareCredentialPanel, leftText, msLeft, shareCredentialOf, type EnvironmentRecord, type ShareCredential } from "@event4u/environment-ui";

import * as ipc from "../ipc.js";
import { t } from "../i18n/index.js";
import { cn } from "../lib/utils.js";
import { EXTEND_STEP, followNexusLanguage, viewOf, type EnvironmentView } from "../environment-bridge.js";

/** How long "Copied" stays on a row. */
const COPIED_MS = 2_000;

export interface TrayEnvironmentsIo {
  status(): Promise<ipc.EnvironmentAnswer>;
  stop(id: string): Promise<ipc.EnvironmentAnswer>;
  extend(id: string, by: string): Promise<ipc.EnvironmentAnswer>;
  /** Shares for 30 minutes after the app's own dialog; the tray's one native call, the same as the window's. */
  share?(id: string): Promise<ipc.EnvironmentAnswer>;
  unshare?(id: string): Promise<ipc.EnvironmentAnswer>;
}

/** The tray's calls, all on its allowlist (cli-allowlist.json, window "tray"). */
export const TRAY_ENVIRONMENTS_IO: TrayEnvironmentsIo = {
  status: () => ipc.environmentStatus(),
  stop: ipc.environmentStop,
  extend: ipc.environmentExtend,
  share: (id) => ipc.environmentShare(id, "share", 30),
  unshare: (id) => ipc.environmentUnshare(id),
};

/** The running environments of a reading; none while the product is absent, too old or not answering. Pure. */
export function runningOf(view: EnvironmentView): EnvironmentRecord[] {
  return view.kind === "ok" ? view.environments.filter((e) => RUNNING_STATES.includes(e.state)) : [];
}

export interface TrayEnvironmentsState {
  envs: EnvironmentRecord[];
  /** The environments whose lifetime warns now. */
  warned: ReadonlySet<string>;
  now: Date;
  busy: ReadonlySet<string>;
  /** The environment whose address was copied a moment ago. */
  copied: string | null;
  /** Why the last action failed; cleared by the next one. */
  error: string | null;
  copy(id: string, url: string): void;
  stop(id: string): Promise<void>;
  extend(id: string): Promise<void>;
  share(id: string): Promise<void>;
  unshare(id: string): Promise<void>;
  /** The credential a share just handed out, by environment: kept in memory only, shown once. */
  credentials: Readonly<Record<string, ShareCredential>>;
  dismissCredential(id: string): void;
}

function without(c: Readonly<Record<string, ShareCredential>>, id: string): Readonly<Record<string, ShareCredential>> {
  if (!(id in c)) return c;
  const { [id]: _gone, ...rest } = c;
  return rest;
}

/** The tray's reading: once when mounted and once per `tick` (the tray shown again), and after each action. */
export function useTrayEnvironments(io: TrayEnvironmentsIo = TRAY_ENVIRONMENTS_IO, tick = 0): TrayEnvironmentsState {
  const [view, setView] = useState<EnvironmentView>({ kind: "loading" });
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Readonly<Record<string, ShareCredential>>>({});
  const asked = useRef(0);
  const live = useRef(true);
  const inFlight = useRef(new Set<string>());
  const ioRef = useRef(io);
  ioRef.current = io;

  useEffect(() => followNexusLanguage(), []);
  useEffect(() => {
    live.current = true;
    return () => void (live.current = false);
  }, []);

  const read = useCallback(async () => {
    const mine = ++asked.current;
    const answer = await ioRef.current.status();
    if (!live.current || mine !== asked.current) return;
    const next = viewOf(answer);
    setView(next);
    setNow(new Date());
    // A credential outlives nothing: once the reading says the environment is not shared (or gone), it goes.
    if (next.kind === "ok") {
      const shared = new Set(next.environments.filter((e) => e.bind.shared).map((e) => e.id));
      setCredentials((c) => (Object.keys(c).every((id) => shared.has(id)) ? c : Object.fromEntries(Object.entries(c).filter(([id]) => shared.has(id)))));
    }
  }, []);

  useEffect(() => void read(), [read, tick]);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(id);
  }, [copied]);

  const run = useCallback(
    async (id: string, call: () => Promise<ipc.EnvironmentAnswer>) => {
      if (inFlight.current.has(id)) return;
      inFlight.current.add(id);
      setBusy((b) => new Set(b).add(id));
      setError(null);
      try {
        const a = await call();
        // A dialog the person did not confirm is their answer; the app's own refusal already speaks the tray's language.
        if (!a.ok && live.current && a.reason === "refused" && a.message) setError(a.message);
        else if (!a.ok && live.current && a.reason !== "cancelled") setError(t("v3tray.env.failed", { message: a.message || a.reason }));
      } catch (e) {
        if (live.current) setError(t("v3tray.env.failed", { message: e instanceof Error ? e.message : String(e) }));
      } finally {
        // The row stays busy until the reading after the action came: a stale row never takes a second click.
        try {
          await read();
        } finally {
          inFlight.current.delete(id);
          if (live.current)
            setBusy((b) => {
              const n = new Set(b);
              n.delete(id);
              return n;
            });
        }
      }
    },
    [read],
  );

  const copy = useCallback((id: string, url: string) => {
    const failed = () => {
      if (!live.current) return;
      setCopied(null);
      setError(t("v3tray.env.copyFailed"));
    };
    setError(null);
    const write = navigator.clipboard?.writeText(url);
    if (!write) return failed();
    void write.then(() => live.current && setCopied(id), failed);
  }, []);
  const stop = useCallback((id: string) => run(id, () => ioRef.current.stop(id)), [run]);
  const extend = useCallback((id: string) => run(id, () => ioRef.current.extend(id, EXTEND_STEP)), [run]);

  const dismissCredential = useCallback((id: string) => setCredentials((c) => without(c, id)), []);
  const share = useCallback(
    (id: string) =>
      run(id, async () => {
        const a = await (ioRef.current.share ?? TRAY_ENVIRONMENTS_IO.share!)(id);
        const credential = a.ok ? shareCredentialOf(a.value) : null;
        if (credential && live.current) setCredentials((c) => ({ ...c, [id]: credential }));
        return a;
      }),
    [run],
  );
  const unshare = useCallback(
    (id: string) =>
      run(id, async () => {
        const a = await (ioRef.current.unshare ?? TRAY_ENVIRONMENTS_IO.unshare!)(id);
        if (a.ok && live.current) setCredentials((c) => without(c, id));
        return a;
      }),
    [run],
  );

  const envs = useMemo(() => runningOf(view), [view]);
  const warned = useMemo(
    () => new Set(view.kind === "ok" ? view.warnings.filter((w) => w.clock === "lifetime").map((w) => w.env) : []),
    [view],
  );
  return { envs, warned, now, busy, copied, error, credentials, copy, stop, extend, share, unshare, dismissCredential };
}

const iconButton =
  "inline-flex size-6 shrink-0 items-center justify-center rounded text-ac-muted hover:bg-ac-raise hover:text-ac-text disabled:opacity-70 disabled:hover:bg-transparent";

/** The tray's section of running environments; nothing while none runs. */
export function TrayEnvironments({
  envs,
  warned,
  now,
  busy,
  copied,
  error,
  credentials = {},
  on,
}: {
  envs: readonly EnvironmentRecord[];
  warned: ReadonlySet<string>;
  now: Date;
  busy: ReadonlySet<string>;
  copied: string | null;
  error: string | null;
  credentials?: Readonly<Record<string, ShareCredential>>;
  on: { dismissCredential?: (id: string) => void; copy: (url: string, id: string) => void; extend: (id: string) => void; stop: (id: string) => void; share?: (id: string) => void; unshare?: (id: string) => void };
}) {
  if (envs.length === 0) return null;
  return (
    <section aria-label={t("v3tray.env.title")} className="border-t border-ac-line px-3 pb-2 pt-1.5">
      <div className="flex h-7 items-center text-[11px] font-semibold text-ac-soft">{t("v3tray.env.title")}</div>
      {/* Capped and scrolling: many environments never push the tray's footer out of the card. */}
      <ul className="flex max-h-[168px] flex-col gap-1 overflow-y-auto">
        {envs.map((e) => {
          const left = msLeft(e.clocks.lifetime?.deadline ?? null, now);
          const isBusy = busy.has(e.id);
          // Kept indefinitely (no deadline): there is nothing to extend, the product would refuse it.
          const endless = left === null;
          return (
            <li key={e.id} className="flex flex-wrap items-center gap-2 rounded-md border border-ac-line bg-ac-bg px-2 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[12px] font-medium text-ac-text">{e.id}</span>
                  {left !== null && (
                    <span
                      data-testid={`tray-env-left-${e.id}`}
                      className={cn("ml-auto shrink-0 font-ac-mono text-[11px]", warned.has(e.id) ? "text-ac-warn-text" : "text-ac-muted")}
                    >
                      {warned.has(e.id) && <AlertTriangle aria-hidden className="mr-1 inline size-3 align-[-2px]" />}
                      {leftText(left)}
                      {warned.has(e.id) && <span className="sr-only"> {t("v3tray.env.warned")}</span>}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <code className="truncate font-ac-mono text-[11px] text-ac-muted">{e.url}</code>
                  {copied === e.id && (
                    <span role="status" className="shrink-0 text-[11px] text-ac-ok-text">
                      {t("v3tray.env.copied")}
                    </span>
                  )}
                </div>
              </div>
              <button type="button" className={iconButton} aria-label={t("v3tray.env.copy", { env: e.id })} title={t("v3tray.env.copy", { env: e.id })} onClick={() => on.copy(e.url, e.id)}>
                <Copy aria-hidden className="size-3.5" />
              </button>
              <button type="button" className={iconButton} disabled={isBusy || endless} aria-label={t("v3tray.env.extend", { env: e.id })} title={t("v3tray.env.extend", { env: e.id })} onClick={() => on.extend(e.id)}>
                <Plus aria-hidden className="size-3.5" />
              </button>
              {!e.bind.shared && on.share && (
                <button type="button" className={iconButton} disabled={isBusy} aria-label={t("v3tray.env.share", { env: e.id })} title={t("v3tray.env.share", { env: e.id })} onClick={() => on.share?.(e.id)}>
                  <Share2 aria-hidden className="size-3.5" />
                </button>
              )}
              {e.bind.shared && on.unshare && (
                <button type="button" className={iconButton} disabled={isBusy} aria-label={t("v3tray.env.unshare", { env: e.id })} title={t("v3tray.env.unshare", { env: e.id })} onClick={() => on.unshare?.(e.id)}>
                  <Link2Off aria-hidden className="size-3.5" />
                </button>
              )}
              <button type="button" className={iconButton} disabled={isBusy} aria-label={t("v3tray.env.stop", { env: e.id })} title={t("v3tray.env.stop", { env: e.id })} onClick={() => on.stop(e.id)}>
                <Square aria-hidden className="size-3" />
              </button>
              {e.bind.shared && credentials[e.id] && (
                <div className="w-full">
                  <ShareCredentialPanel credential={credentials[e.id]!} onDismiss={() => on.dismissCredential?.(e.id)} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="mt-1 text-[11px] text-ac-warn-text">
          {error}
        </p>
      )}
    </section>
  );
}
