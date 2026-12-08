/**
 * The Resume dialog of a past session (spec §8.4): what will happen, in which folder and on which account,
 * and how (continue, fork, another account, a new session with the brief). `ResumeDialog` is the view;
 * `ResumeDialogHost` reads the CLI's preflight (`sessions resume … --json`, which runs nothing) on each way and
 * opens the embedded terminal with the matching `TermOp` arguments only when the primary is chosen.
 */

import { useEffect, useState } from "react";
import { Check, TriangleAlert } from "lucide-react";

import * as ipc from "../ipc.js";
import { t } from "../i18n/index.js";
import { Button } from "../ui/Button.js";
import { CopyButton } from "../ui/CopyButton.js";
import { Segmented } from "../ui/Segmented.js";
import { Dialog } from "../ui/Overlay.js";

export type ResumeHow = "continue" | "fork" | "account" | "brief";
export type ResumeState = { state: "loading" } | { state: "idle" } | { state: "ready"; pf: ipc.ResumePreflight } | { state: "failed"; reason: string };
export interface ResumeAccount { name: string }

const HOWS: ResumeHow[] = ["continue", "fork", "account", "brief"];

/** The primary's label, named after what it does. Pure. */
export function resumeLabel(how: ResumeHow, target: ipc.ResumePreflight["target"] | null, to?: string): string {
  if (how === "account") return t("resume.do.account", { account: to ?? "" });
  if (how === "brief") return t("resume.do.brief");
  if (how === "fork") return t("resume.do.fork");
  if (target === "new_worktree") return t("resume.do.newWorktree");
  if (target === "worktree") return t("resume.do.worktree");
  if (target === "same_cwd") return t("resume.do.sameFolder");
  return t("resume.do.plain");
}

/** The terminal arguments of the chosen way: `sessions resume KEY [--how H] [--to ACCOUNT] [--expect-target T] --yes`.
 *  `target` is the plan the person saw; the CLI refuses to run a different one. Pure. */
export function resumeArgs(key: string, how: ResumeHow, to?: string, target?: ipc.ResumePreflight["target"]): string[] {
  return ["sessions", "resume", key, ...(how === "continue" ? [] : ["--how", how]), ...(how === "account" && to ? ["--to", to] : []), ...(target ? ["--expect-target", target] : []), "--yes"];
}

const CHECK_IDS = new Set([
  "folder.exists", "folder.gone", "branch.exists", "branch.goneReachable", "branch.goneLost",
  "tree.cleanWorktree", "tree.cleanMain", "tree.dirtyWorktree", "tree.dirtyMain",
  "account.notSignedIn", "account.ready", "account.readyPct",
]);

/** A check line in the app's language when the CLI named it by an id the app knows, else the CLI's own words. Pure. */
export function checkText(c: ipc.ResumeCheck): string {
  if (c.id === undefined || !CHECK_IDS.has(c.id)) return c.text;
  return t(`resume.check.${c.id}` as "resume.check.folder.exists", c.params);
}

/** The command line is quoted for a POSIX shell; on Windows say so. */
const IS_WINDOWS = typeof navigator !== "undefined" && /Win/i.test(navigator.platform || navigator.userAgent);

export function ResumeDialog({ codex, how, onHow, accounts, to, onTo, pre, busy, windows = IS_WINDOWS, onConfirm, onClose }: {
  /** A Codex session resumes as it is: only Continue is offered. */
  codex: boolean;
  how: ResumeHow;
  onHow: (h: ResumeHow) => void;
  /** The other accounts of the session's tool. */
  accounts: ResumeAccount[];
  to: string;
  onTo: (name: string) => void;
  pre: ResumeState;
  busy?: boolean;
  /** The platform is Windows: the previewed line is for a POSIX shell. */
  windows?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const pf = pre.state === "ready" ? pre.pf : null;
  const why = codex ? t("resume.how.codexOnly") : undefined;
  const ready = pf !== null && !busy && (how !== "account" || to !== "");
  const lines = pf?.commandLines ?? [];
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("resume.title")}
      kicker={t("resume.kicker")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("resume.cancel")}
          </Button>
          <Button variant="primary" disabled={!ready} onClick={onConfirm}>
            {busy ? t("resume.opening") : resumeLabel(how, pf?.target ?? null, to)}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[12.5px] text-ac-soft">
        <p className="text-ac-muted">{t("resume.sub")}</p>
        <Segmented<ResumeHow>
          label={t("resume.how")}
          value={how}
          onChange={onHow}
          options={HOWS.map((h) => ({ value: h, label: t(`resume.how.${h}` as "resume.how.continue"), ...(codex && h !== "continue" ? { disabled: true, why } : {}) }))}
        />
        {how === "account" && (
          <label className="flex items-center gap-2">
            <span className="text-ac-muted">{t("resume.account")}</span>
            {accounts.length === 0 ? (
              <span>{t("resume.account.none")}</span>
            ) : (
              <select aria-label={t("resume.account")} value={to} onChange={(e) => onTo(e.target.value)} className="rounded-md border border-ac-line bg-ac-bg px-2 py-1 text-ac-text">
                <option value="" disabled>
                  {t("resume.account.pick")}
                </option>
                {accounts.map((a) => (
                  <option key={a.name} value={a.name}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
          </label>
        )}
        {pre.state === "loading" && <p role="status">{t("resume.loading")}</p>}
        {pre.state === "failed" && (
          <p role="alert" className="text-ac-alert-text">
            {t("resume.failed", { reason: pre.reason })}
          </p>
        )}
        {pf && (
          <>
            {pf.checks.length > 0 && (
              <ul aria-label={t("resume.checks")} className="space-y-1">
                {pf.checks.map((c, i) => (
                  <li key={i} data-check={c.ok ? "ok" : "warn"} className="flex items-start gap-2">
                    {c.ok ? <Check className="mt-0.5 size-3.5 shrink-0 text-ac-ok-text" aria-label={t("resume.check.ok")} /> : <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-ac-warn" aria-label={t("resume.check.warn")} />}
                    <span>{checkText(c)}</span>
                  </li>
                ))}
              </ul>
            )}
            {pf.suggestion && <p className="text-ac-text">{pf.suggestion}</p>}
            <p>
              <span className="text-ac-muted">{t("resume.folder")}: </span>
              <span className="font-mono">{pf.cwd ?? t("resume.folder.none")}</span>
            </p>
            {lines.length > 0 && (
              <div>
                <div className="mb-1 flex items-center gap-1 text-ac-muted">
                  {t("resume.command")}
                  <CopyButton text={lines.join("\n")} label={t("resume.copy")} />
                </div>
                <pre data-resume-command="" className="overflow-x-auto rounded-md border border-ac-line bg-ac-bg px-2.5 py-2 font-mono text-[11.5px] text-ac-text">
                  {lines.join("\n")}
                </pre>
                {windows && <p className="mt-1 text-ac-muted">{t("resume.command.posix")}</p>}
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Reads the preflight for each way, and runs `run(args)` (the terminal) on the primary. */
export function ResumeDialogHost({ sessionKey, accounts, read = ipc.resumePreflight, run, windows, onClose }: {
  sessionKey: string;
  windows?: boolean;
  accounts: ResumeAccount[];
  read?: typeof ipc.resumePreflight;
  run: (args: string[]) => void;
  onClose: () => void;
}) {
  const codex = sessionKey.startsWith("codex/");
  const [how, setHow] = useState<ResumeHow>("continue");
  const [to, setTo] = useState("");
  const [pre, setPre] = useState<ResumeState>({ state: "loading" });
  useEffect(() => {
    if (how === "account" && !to) return setPre({ state: "idle" });
    let live = true;
    setPre({ state: "loading" });
    read(sessionKey, how, how === "account" ? to : undefined).then(
      (pf) => live && setPre({ state: "ready", pf }),
      (e) => live && setPre({ state: "failed", reason: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      live = false;
    };
  }, [sessionKey, how, to, read]);
  return <ResumeDialog codex={codex} how={how} onHow={setHow} accounts={accounts} to={to} onTo={setTo} pre={pre} {...(windows !== undefined ? { windows } : {})} onConfirm={() => run(resumeArgs(sessionKey, how, to, pre.state === "ready" ? pre.pf.target : null))} onClose={onClose} />;
}
