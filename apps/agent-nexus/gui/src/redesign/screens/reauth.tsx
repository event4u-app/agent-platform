import { useEffect, useRef, useState } from "react";
import { ExternalLink, LoaderCircle, ShieldAlert } from "lucide-react";
import { t, tp, type TKey } from "../../i18n/index.js";
import { APP_WINDOW, DEFAULT_BROWSER_ID, finishSignInRequest, listBrowsers, listProfiles, type BrowserInfo, type SignInRequestOutcome } from "../../ipc.js";
import { getLoginBrowser, getLoginIsolated, getSignInAuto, setLoginBrowser, setLoginIsolated } from "../../settings-store.js";
import { signInQueue } from "../../sign-in-queue.js";
import { closeSignIn, followSlot, skipSignInSteps } from "../../sign-in-slot.js";
import { tauriBackend } from "../../terminal.js";
import type { ProviderId } from "../../transforms.js";
import { AccountDot } from "../../ui/AccountDot.js";
import { Badge } from "../../ui/Badge.js";
import { Button } from "../../ui/Button.js";
import { Card, DefinitionList } from "../../ui/Card.js";
import { Copyable } from "../../ui/CopyButton.js";
import { ago, expiry } from "../../ui/format.js";
import { Dialog } from "../../ui/Overlay.js";
import { Select } from "../../ui/Select.js";
import { Switch } from "../../ui/Switch.js";
import { TOOL_LABEL } from "../../vm/rules.js";
import { useAS } from "../../vm/store.js";
import type { Tool } from "../../vm/types.js";
import { providerOf, reauthOutcome, signInArgs } from "./account-logic.js";
import { XtermBox } from "./terminal-sheet.js";

const SIGN_IN_WITH: Record<Tool, TKey> = {
  claude: "accounts.reauth.withClaude",
  codex: "accounts.reauth.withChatGpt",
  gemini: "accounts.reauth.withGoogle",
  antigravity: "accounts.reauth.withGoogle",
};

/** The identity `list` reports for one profile right now; null = none. */
export async function readIdentity(provider: ProviderId, name: string): Promise<{ exists: boolean; identity: string | null }> {
  const row = (await listProfiles()).find((r) => r.provider === provider && r.name === name);
  return { exists: !!row, identity: row?.identity ?? null };
}

type Step = "start" | "pending" | "verified" | "mismatch";


/** The installed browsers, once read; empty until then and where none apply. */
function useBrowsers(): BrowserInfo[] {
  const [list, setList] = useState<BrowserInfo[]>([]);
  useEffect(() => {
    let alive = true;
    listBrowsers().then(
      (l) => alive && setList(l),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  return list;
}

export interface LoginBrowser {
  browsers: BrowserInfo[];
  /** Only Claude's sign-in follows a chosen browser. */
  choosable: boolean;
  /** APP_WINDOW (Agent Nexus's sign-in window), DEFAULT_BROWSER_ID or a browser id; a remembered browser that is gone falls back to the window. */
  browser: string;
  pick(id: string): void;
  /** The chosen browser can keep one profile per account. */
  canIsolate: boolean;
  /** The sign-in opens in the account's own browser profile. */
  isolated: boolean;
  setIsolated(on: boolean): void;
  /** This one sign-in skips the global sign-in steps (the window only fills in); never remembered. */
  skipSteps: boolean;
  setSkipSteps(on: boolean): void;
}

/** The browser a sign-in opens in, remembered across sign-ins. */
export function useLoginBrowser(tool: Tool): LoginBrowser {
  const browsers = useBrowsers();
  const [picked, setPicked] = useState(getLoginBrowser);
  const [isolatedPref, setIsolatedPref] = useState(getLoginIsolated);
  const [skipSteps, setSkipSteps] = useState(false);
  const choosable = tool === "claude";
  const known = picked === APP_WINDOW || picked === DEFAULT_BROWSER_ID || browsers.some((b) => b.id === picked);
  const browser = choosable && known ? picked : APP_WINDOW;
  const canIsolate = browsers.some((b) => b.id === browser && b.isolatable);
  return {
    browsers,
    choosable,
    browser,
    pick: (id) => {
      setPicked(id);
      setLoginBrowser(id);
    },
    canIsolate,
    isolated: canIsolate && isolatedPref,
    setIsolated: (on) => {
      setIsolatedPref(on);
      setLoginIsolated(on);
    },
    skipSteps,
    setSkipSteps,
  };
}

export function LoginBrowserField({ tool, login }: { tool: Tool; login: LoginBrowser }) {
  return (
    <>
      {login.choosable && (
        <Select
          label={t("accounts.reauth.openIn")}
          value={login.browser}
          onChange={(v) => login.pick(v)}
          options={[
            { value: APP_WINDOW, label: t("accounts.reauth.appWindow") },
            { value: DEFAULT_BROWSER_ID, label: t("accounts.reauth.defaultBrowser") },
            ...login.browsers.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
      )}
      {login.choosable && login.browser === APP_WINDOW && getSignInAuto() !== "off" && (
        <label className="flex items-start justify-between gap-3 text-xs">
          <span>
            <span className="block text-ac-text">{t("accounts.reauth.skipSteps")}</span>
            <span className="block text-ac-muted">{t(getSignInAuto() === "all" ? "accounts.reauth.skipStepsAll" : "accounts.reauth.skipStepsEmail")}</span>
          </span>
          <Switch checked={login.skipSteps} onChange={login.setSkipSteps} label={t("accounts.reauth.skipSteps")} />
        </label>
      )}
      {login.choosable && login.canIsolate && (
        <label className="flex items-start justify-between gap-3 text-xs">
          <span>
            <span className="block text-ac-text">{t("accounts.reauth.ownProfile")}</span>
            <span className="block text-ac-muted">{t("accounts.reauth.ownProfileDetail")}</span>
          </span>
          <Switch checked={login.isolated} onChange={login.setIsolated} label={t("accounts.reauth.ownProfile")} />
        </label>
      )}
      {tool === "codex" && login.browsers.length > 0 && (
        <p className="text-xs text-ac-muted">
          {t("accounts.reauth.codexBrowser")}
        </p>
      )}
    </>
  );
}

/** Whether a sign-in from the app shows in Agent Nexus's own window (Antigravity signs in its own way). */
export function signsInInApp(tool: Tool, browser: string): boolean {
  if (tool === "antigravity") return false;
  return tool !== "claude" || browser === APP_WINDOW;
}

/** Where Agent Nexus's sign-in window sits inside the dialog (owner, 2026-11-29): claude.ai cannot be
 *  framed, so the real window is kept frameless over this box. Closing the dialog closes it. */
export function SignInPane({ skipSteps = false }: { skipSteps?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    skipSignInSteps(skipSteps);
    return () => skipSignInSteps(false);
  }, [skipSteps]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = followSlot(el);
    return () => {
      stop();
      void closeSignIn();
    };
  }, []);
  return (
    <div ref={ref} data-signin-slot className="flex h-[min(560px,58vh)] items-center justify-center rounded-lg border border-ac-line bg-ac-bg text-xs text-ac-muted">
      <LoaderCircle className="mr-2 size-3.5 animate-spin" /> {t("accounts.reauth.loadingSignIn")}
    </div>
  );
}

/** Sign in / Sign in again. Bundle `DP` (dialog 540). The provider login runs in
 *  the built-in terminal; afterwards the identity is read again and compared. */
export function ReauthDialog({ accountId, requestId }: { accountId: string; /** Handed over by `login` in a plain terminal: start at once, report back. */ requestId?: string }) {
  const s = useAS();
  const a = s.accountById(accountId);
  const [step, setStep] = useState<Step>(requestId ? "pending" : "start");
  const [run, setRun] = useState(requestId ? 1 : 0);
  // The waiting `login` gets exactly one answer.
  const answered = useRef(false);
  const answer = (outcome: SignInRequestOutcome) => {
    if (!requestId || answered.current) return;
    answered.current = true;
    void finishSignInRequest(requestId, outcome).catch(() => {});
  };
  const [seen, setSeen] = useState<string | null>(null);
  const login = useLoginBrowser(a?.tool ?? "claude");
  // A started sign-in holds its provider until this dialog closes; one asked for meanwhile waits (5.3).
  const holding = step !== "start" && !!a;
  useEffect(() => {
    if (!holding || !a) return;
    signInQueue.hold(a.tool, a.id);
    return () => signInQueue.release(a.tool, a.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holding, a?.id]);
  if (!a) return null;
  const shown = seen ?? a.identity;
  // A handed-over sign-in runs in the app's own window, whatever browser this dialog last remembered.
  const browser = requestId ? APP_WINDOW : login.browser;
  const isolated = requestId ? false : login.isolated;
  const inApp = signsInInApp(a.tool, browser);
  const provider = providerOf(a.tool);
  const waiting = s.sessions.filter((x) => x.accountId === a.id && x.state === "auth-paused");
  const first = !a.identity;
  const before = a.identity;

  async function finished(code: number | null) {
    if (!provider || !a) return;
    try {
      const now = await readIdentity(provider, a.name);
      const outcome = reauthOutcome(code, before, now.identity);
      answer(outcome === "verified" ? "verified" : outcome === "mismatch" ? "wrong-account" : "unfinished");
      setSeen(now.identity);
      if (outcome === "unfinished") {
        setStep("start");
        s.toast({ tone: "warn", text: t("accounts.reauth.unfinished") });
      } else setStep(outcome);
    } catch (e) {
      setStep("start");
      answer("error");
      s.toast({ tone: "alert", text: t("accounts.reauth.readFailed", { error: e instanceof Error ? e.message : String(e) }) });
    }
    void s.reload();
  }

  const close = () => {
    answer("cancelled");
    s.close();
    if (step !== "start") void s.reload();
  };

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && close()}
      kicker={first ? t("accounts.action.signIn") : t("accounts.action.signInAgain")}
      title={
        <span className="inline-flex items-center gap-2.5">
          <AccountDot color={a.color} size={12} /> {TOOL_LABEL[a.tool]} · {a.name}
        </span>
      }
      width={step === "pending" && inApp ? 640 : 540}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={close}>
            {t("accounts.action.later")}
          </Button>
          <span className="flex-1" />
          {step === "start" && (
            <Button
              size="sm"
              variant="primary"
              disabled={!provider}
              title={provider ? undefined : t("accounts.reauth.noBackend", { tool: TOOL_LABEL[a.tool] })}
              onClick={() => {
                setRun((n) => n + 1);
                setStep("pending");
              }}
            >
              <ExternalLink /> {t(SIGN_IN_WITH[a.tool])}
            </Button>
          )}
          {step === "pending" && (
            <Button size="sm" disabled>
              <LoaderCircle className="animate-spin" /> {t("accounts.reauth.waitingBrowser")}
            </Button>
          )}
          {step === "verified" && (
            <Button size="sm" variant="primary" onClick={close}>
              {waiting.length ? tp("accounts.reauth.doneContinue", waiting.length) : t("common.done")}
            </Button>
          )}
          {step === "mismatch" && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setRun((n) => n + 1);
                setStep("pending");
              }}
            >
              <ExternalLink /> {t("accounts.action.tryAgain")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {a.auth?.reason && step === "start" && (
          <Card className="flex items-start gap-3 p-3">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-ac-warn" />
            <p className="text-[13px] text-ac-soft">{a.auth.reason}</p>
          </Card>
        )}
        {step === "start" && (
          <>
            <p className="text-[13px] text-ac-soft">{t("accounts.reauth.intro", { tool: TOOL_LABEL[a.tool] })}</p>
            <DefinitionList
              rows={[
                [t("accounts.reauth.expected"), a.identity ? <Copyable text={a.identity} /> : t("accounts.reauth.anyFirst")],
                [t("accounts.lastRefresh"), a.auth?.lastRefreshAt ? ago(a.auth.lastRefreshAt, s.now) : "—"],
                [t("accounts.reauth.waitingSessions"), waiting.length ? waiting.map((x) => x.project).join(", ") : t("accounts.reauth.none")],
              ]}
            />
            <LoginBrowserField tool={a.tool} login={login} />
          </>
        )}
        {step === "pending" && provider && (
          <>
            {inApp ? <SignInPane skipSteps={login.skipSteps} /> : <p className="text-[13px] text-ac-soft">{t("accounts.reauth.finishInBrowser")}</p>}
            <div className={`flex ${inApp ? "h-[110px]" : "h-[280px]"} overflow-hidden rounded-lg border border-ac-line bg-ac-bg p-3`}>
              <XtermBox key={run} args={signInArgs(provider, a.name, true, browser || undefined, isolated)} backend={tauriBackend} onExit={(code) => void finished(code)} />
            </div>
          </>
        )}
        {step === "verified" && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Badge tone="ok" dot>
                {t("accounts.auth.connected")}
              </Badge>
              {shown && <Copyable text={shown} className="text-[13px] text-ac-text" />}
            </div>
            <p className="text-xs text-ac-muted">
              {[
                before ? t("accounts.reauth.sameAccount") : "",
                a.auth?.expiresAt ? t("accounts.reauth.runsUntil", { when: expiry(a.auth.expiresAt, s.now) }) : "",
                waiting.length ? t("accounts.reauth.pausedContinue") : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          </div>
        )}
        {step === "mismatch" && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Badge tone="alert" dot>
                {t("accounts.state.wrongAccount")}
              </Badge>
              {seen && <Copyable text={seen} className="text-[13px] text-ac-text" />}
            </div>
            <p className="text-xs text-ac-muted">{t("accounts.reauth.mismatch", { who: a.identity ?? t("accounts.reauth.wantedAccount") })}</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
