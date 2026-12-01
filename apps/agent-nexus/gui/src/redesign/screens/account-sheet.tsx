import { useEffect, useState } from "react";
import { AppWindow, Check, ExternalLink, LogOut, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { t, tp, type TKey } from "../../i18n/index.js";
import { cn } from "../../lib/utils.js";
import { hasUsageReadout, type ProfileLabel } from "../../transforms.js";
import { AccountDot, identityColor } from "../../ui/AccountDot.js";
import { Badge } from "../../ui/Badge.js";
import { Button, IconButton } from "../../ui/Button.js";
import { DefinitionList } from "../../ui/Card.js";
import { Copyable } from "../../ui/CopyButton.js";
import { ago, expiry } from "../../ui/format.js";
import { UsageWindowRow } from "../../ui/Meters.js";
import { Sheet, SheetSection } from "../../ui/Overlay.js";
import { Segmented } from "../../ui/Segmented.js";
import { SessionStateIcon } from "../../ui/SessionStateIcon.js";
import { Switch } from "../../ui/Switch.js";
import { TextInput } from "../../ui/TextInput.js";
import { isStale, nextInPools, TOOL_LABEL } from "../../vm/rules.js";
import { useAS, type AccountSection } from "../../vm/store.js";
import { IDENTITY_COLORS, type AuthHealth, type AuthState, type IdentityColor } from "../../vm/types.js";
import { attempt, confirmLogout, confirmRedeem, confirmRemove, refreshOne } from "./account-actions.js";
import { canSaveName, hasReadout, nameProblem, tagLabel } from "./account-logic.js";
import { appFor, hasLauncher } from "./logic.js";
import { AccountStateBadge } from "./rows.js";
import { Sparkline, useUsageHistory } from "./usage-history.js";
import { WebButton } from "../../v3/web-seat.js";

const LABELS: ProfileLabel[] = ["Work", "Personal", "Other"];

const AUTH_BADGE: Record<AuthState, { labelKey: TKey; tone: "ok" | "info" | "warn" | "alert" | "neutral" }> = {
  connected: { labelKey: "accounts.auth.connected", tone: "ok" },
  refreshing: { labelKey: "accounts.auth.refreshing", tone: "info" },
  expiring: { labelKey: "accounts.auth.expiresSoon", tone: "warn" },
  "sign-in-needed": { labelKey: "accounts.state.signInNeeded", tone: "warn" },
  "wrong-account": { labelKey: "accounts.state.wrongAccount", tone: "alert" },
  unknown: { labelKey: "accounts.auth.unknown", tone: "neutral" },
};

const COLOUR_KEY: Record<IdentityColor, TKey> = {
  orange: "accounts.colour.orange",
  blue: "accounts.colour.blue",
  green: "accounts.colour.green",
  purple: "accounts.colour.purple",
  yellow: "accounts.colour.yellow",
  teal: "accounts.colour.teal",
  pink: "accounts.colour.pink",
  red: "accounts.colour.red",
};

const UNKNOWN_AUTH: AuthHealth = {
  state: "unknown",
  expiresAt: null,
  lastRefreshAt: null,
  checkedAt: null,
  method: null,
  autoRefresh: null,
  keptFreshBy: null,
};

/** Colour swatches. Bundle `_0`. */
export function ColourPicker({ value, onChange }: { value: IdentityColor; onChange: (c: IdentityColor) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="ac-caps">{t("accounts.colour.title")}</span>
      <div role="radiogroup" aria-label={t("accounts.colour.groupLabel")} className="flex flex-wrap gap-2">
        {IDENTITY_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            aria-label={t(COLOUR_KEY[c])}
            title={t(COLOUR_KEY[c])}
            onClick={() => onChange(c)}
            className={cn(
              "inline-flex size-8 items-center justify-center rounded-md border transition-colors",
              value === c ? "border-ac-brand-line bg-ac-brand-tint" : "border-ac-line hover:border-ac-line2",
            )}
          >
            <span className="inline-flex size-4 items-center justify-center rounded-full" style={{ background: identityColor(c) }}>
              {value === c && <Check className="size-3 text-ac-on-color" strokeWidth={3} />}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Bundle `M0`. */
export function TagPicker({ value, onChange }: { value: ProfileLabel | null; onChange: (v: ProfileLabel) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="ac-caps">{t("accounts.tag.title")}</span>
      <Segmented<ProfileLabel | "">
        label={t("accounts.tag.title")}
        value={value ?? ""}
        onChange={(v) => v && onChange(v)}
        options={LABELS.map((l) => ({ value: l, label: tagLabel(l) }))}
      />
      <span className="text-[11px] text-ac-faint">{t("accounts.tag.hint")}</span>
    </div>
  );
}

/** Bundle `T0`. */
export function PoolsPicker({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const s = useAS();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="ac-caps">{t("accounts.pools.title")}</span>
      <div className="flex flex-wrap gap-1.5">
        {s.pools.map((p) => {
          const on = value.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(on ? value.filter((x) => x !== p.id) : [...value, p.id])}
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors",
                on ? "border-ac-brand-line bg-ac-brand-tint text-ac-text" : "border-ac-line text-ac-muted hover:border-ac-line2 hover:text-ac-text",
              )}
            >
              {on && <Check className="size-3" />} {p.label}
            </button>
          );
        })}
      </div>
      <span className="text-[11px] text-ac-faint">{t("accounts.pools.hint")}</span>
    </div>
  );
}

/** Account detail sheet. Bundle `GP` (sheet 500). */
/** Ended sessions are added this many at a time. */
const OLDER_STEP = 10;

export function AccountSheet({ id, section }: { id: string; section?: AccountSection }) {
  const s = useAS();
  const a = s.accountById(id);
  const [protOn, setProtOn] = useState(a?.protection?.enabled ?? true);
  const [name, setName] = useState(a?.name ?? "");
  const [label, setLabel] = useState<ProfileLabel | null>(a?.label ?? null);
  const [color, setColor] = useState<IdentityColor>(a?.color ?? "blue");
  const [pools, setPools] = useState<string[]>(a?.pools ?? []);
  const history = useUsageHistory(a ? [a] : [], s.now);
  const [refreshing, setRefreshing] = useState(false);
  const [olderShown, setOlderShown] = useState(0);
  const exists = !!a;
  // A menu entry names a section: open there, with the name ready to edit.
  // Runs after the sheet's own open-focus, so the name field keeps the focus.
  useEffect(() => {
    if (!section || !exists) return;
    document.getElementById(`account-${section}`)?.scrollIntoView?.({ block: "start" });
    if (section === "edit") {
      const input = document.getElementById("acc-name") as HTMLInputElement | null;
      input?.focus({ preventScroll: true });
      input?.select();
    }
  }, [section, exists]);
  if (!a) return null;
  const acc = a;
  const readout = a.tool !== "gemini" && hasUsageReadout(a.tool);
  const signedOut = a.state === "signed-out";
  const auth = a.auth ?? UNKNOWN_AUTH;
  const app = appFor(s, a.tool);
  const next = nextInPools(s.accounts, a.tool, s.pools, s.now).get(a.id);
  const sessions = s.sessions.filter((x) => x.accountId === a.id && !x.trashed);
  // Running first; the ended ones newest first, shown ten at a time (owner, 2026-11-26).
  const byRecent = (x: { lastActiveAt: number }, y: { lastActiveAt: number }) => y.lastActiveAt - x.lastActiveAt;
  const active = sessions.filter((x) => x.state !== "done").sort(byRecent);
  const older = sessions.filter((x) => x.state === "done").sort(byRecent);
  const surfaces = s.surfaces.filter((x) => x.tool === a.tool);
  const valid = canSaveName(name, a.name);

  function save() {
    if (!valid) return;
    const nextName = name.trim() || acc.name;
    const act = s.act;
    const protChanged = protOn !== (acc.protection?.enabled ?? true);
    const added = pools.filter((p) => !acc.pools.includes(p));
    const removed = acc.pools.filter((p) => !pools.includes(p));
    const labelChanged = label !== acc.label;
    const colorChanged = color !== acc.color;
    attempt(
      s,
      (async () => {
        // Everything keyed by the old id first; the rename changes the id.
        if (protChanged) await act.setProtection?.(acc.id, { enabled: protOn });
        for (const p of added) await act.setPoolMembership?.(p, acc.id, true);
        for (const p of removed) await act.setPoolMembership?.(p, acc.id, false);
        if (labelChanged || colorChanged || nextName !== acc.name) {
          await act.updateAccount?.(acc.id, {
            ...(labelChanged ? { label } : {}),
            ...(colorChanged ? { color } : {}),
            ...(nextName !== acc.name ? { name: nextName } : {}),
          });
        }
      })(),
      t("accounts.sheet.saveFailed", { name: acc.name }),
    );
    s.update((vm) => ({
      accounts: vm.accounts.map((m) =>
        m.id === acc.id
          ? { ...m, name: nextName, label, color, pools, protection: m.protection ? { ...m.protection, enabled: protOn } : m.protection }
          : m,
      ),
      pools: vm.pools.map((p) => ({
        ...p,
        accountIds: pools.includes(p.id) ? Array.from(new Set([...p.accountIds, acc.id])) : p.accountIds.filter((x) => x !== acc.id),
      })),
    }));
    s.close();
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && s.close()}
      kicker={t("accounts.sheet.kicker", { tool: TOOL_LABEL[a.tool] })}
      title={
        <span className="inline-flex items-center gap-2.5">
          <AccountDot color={a.color} size={12} /> {a.name}
        </span>
      }
      width={500}
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={() => s.close()}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" variant="primary" onClick={save} disabled={!valid}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <SheetSection
          title={t("accounts.sheet.identity")}
          aside={
            <span className="flex items-center gap-1">
              {app && (
                <Button size="sm" variant="ghost" onClick={() => attempt(s, s.act.openApp?.(app, a.id), t("accounts.actions.openAppFailed"))} disabled={a.state === "signed-out"}>
                  <AppWindow /> {t("accounts.sheet.openApp", { tool: TOOL_LABEL[a.tool] })}
                </Button>
              )}
              {/* The v3 window's web button; without its provider (the 2.11 window) none shows. */}
              <WebButton a={{ key: a.id, tool: a.tool, name: a.name, identity: a.identity }} className="size-7" />
            </span>
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            {a.isDefault && <Badge tone="brand">{t("accounts.badge.default")}</Badge>}
            {next && <Badge tone="info">{t("accounts.badge.nextIn", { pool: next })}</Badge>}
            {!["signed-out", "wrong-account", "checking"].includes(a.state) && <AccountStateBadge account={a} />}
          </div>
          <DefinitionList
            rows={[
              [t("accounts.sheet.signedInAs"), a.identity ? <Copyable text={a.identity} /> : "—"],
              [t("accounts.sheet.plan"), a.plan ?? "—"],
              [t("accounts.tag.title"), a.label ? tagLabel(a.label) : "—"],
              [t("accounts.sheet.pools"), a.pools.map((p) => s.pools.find((x) => x.id === p)?.label ?? p).join(", ") || "—"],
            ]}
          />
          {a.desktopForeign && (
            <p className="text-xs text-ac-warn-text">{t("accounts.sheet.desktopForeign", { who: a.desktopForeign.join(", "), name: a.name })}</p>
          )}
        </SheetSection>

        <SheetSection title={t("accounts.sheet.signInSection")}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={AUTH_BADGE[auth.state].tone} dot>
              {auth.state === "expiring" && auth.expiresAt ? t("accounts.sheet.expiresBadge", { when: expiry(auth.expiresAt, s.now) }) : t(AUTH_BADGE[auth.state].labelKey)}
            </Badge>
            {auth.checkedAt && <span className="text-[11px] text-ac-faint">{t("accounts.sheet.checked", { when: ago(auth.checkedAt, s.now) })}</span>}
          </div>
          <DefinitionList
            rows={[
              [t("accounts.sheet.expires"), auth.expiresAt ? t("accounts.sheet.expiresValue", { when: expiry(auth.expiresAt, s.now) }) : t("accounts.sheet.notReported")],
              [t("accounts.lastRefresh"), auth.lastRefreshAt ? ago(auth.lastRefreshAt, s.now) : "—"],
              [t("accounts.sheet.keptFreshBy"), auth.keptFreshBy ?? auth.method ?? "—"],
            ]}
          />
          {a.runsAs && (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-ac-warn bg-ac-warn-tint px-3 py-2">
              <span className="flex items-start gap-2 text-xs text-ac-warn-text">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                {t("accounts.sheet.runsAs", { other: a.runsAs, own: a.identity ?? a.name })}
              </span>
              <Button size="sm" variant="primary" onClick={() => s.open({ kind: "reauth", accountId: a.id })}>
                {t("accounts.action.signInAgain")}
              </Button>
            </div>
          )}
          {(a.state === "signed-out" || a.state === "wrong-account") && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-ac-line px-3 py-2">
              <span className="text-xs text-ac-muted">{auth.reason ?? t("accounts.sheet.needsSignIn")}</span>
              <Button size="sm" variant="primary" onClick={() => s.open({ kind: "reauth", accountId: a.id })}>
                {t("accounts.action.signIn")}
              </Button>
            </div>
          )}
          {/* Sign out without removing (owner, 2026-12-01). Antigravity keeps its login itself. */}
          {a.tool !== "antigravity" && !["signed-out", "wrong-account"].includes(a.state) && auth.state !== "sign-in-needed" && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-ac-line px-3 py-2">
              <span className="text-xs text-ac-muted">{t("accounts.sheet.logoutNote")}</span>
              <Button size="sm" variant="danger" disabled={!s.act.logoutAccount} onClick={() => confirmLogout(a, s)}>
                <LogOut /> {t("accounts.sheet.logoutButton")}
              </Button>
            </div>
          )}
        </SheetSection>

        {surfaces.length > 0 && (
          <SheetSection title={t("accounts.sheet.desktopApps")}>
            <div className="flex flex-col gap-1.5">
              {surfaces.map((x) => (
                <div key={x.id} className="flex items-center justify-between gap-3 text-xs">
                  <span className={x.detected ? "text-ac-text" : "text-ac-faint"}>{x.name}</span>
                  <span className="text-ac-muted">
                    {!x.detected ? t("accounts.sheet.notInstalled") : hasLauncher(s.launchers, x.id, a.id) ? t("accounts.sheet.ownLauncher") : t("accounts.sheet.openFromAgentSwitch")}
                  </span>
                </div>
              ))}
            </div>
          </SheetSection>
        )}

        {a.tool === "claude" && a.agentConfigRoot !== undefined && (
          <SheetSection
            title={t("accounts.agentConfig.title")}
            aside={
              <Switch
                label={t("accounts.agentConfig.switch")}
                checked={a.agentConfigRoot !== null}
                disabled={!s.act.setAgentConfigRoot}
                onChange={(own) => {
                  attempt(s, s.act.setAgentConfigRoot?.(a.id, own), t("accounts.agentConfig.failed", { name: a.name }));
                  s.update((vm) => ({ accounts: vm.accounts.map((o) => (o.id === a.id ? { ...o, agentConfigRoot: own ? "" : null } : o)) }));
                }}
              />
            }
          >
            <p className="text-xs text-ac-muted">
              {a.agentConfigRoot === null ? t("accounts.agentConfig.shared") : t("accounts.agentConfig.own", { path: a.agentConfigRoot || t("accounts.agentConfig.ownFolder") })}
            </p>
            <p className="text-[11px] text-ac-faint">{t("accounts.agentConfig.lifecycle")}</p>
          </SheetSection>
        )}

        <SheetSection title={t("accounts.protection.title")} aside={<Switch label={t("accounts.protection.title")} checked={protOn} onChange={setProtOn} disabled={!s.act.setProtection} />}>
          <p className="text-xs text-ac-muted">
            {protOn
              ? t("accounts.protection.onBody", { pct: a.threshold })
              : t("accounts.protection.offBody")}
          </p>
        </SheetSection>

        {(a.windows.length > 0 || readout) && (
          <SheetSection
            id="account-usage"
            title={t("accounts.capacity")}
            aside={
              <span className="flex items-center gap-1">
                <span className={cn("text-[11px]", isStale(a.checkedAt, s.now) ? "text-ac-warn-text" : "text-ac-faint")}>
                  {t("accounts.sheet.checked", { when: a.checkedAt ? ago(a.checkedAt, s.now) : t("common.never") })}
                </span>
                {readout && (
                  <IconButton
                    label={t("accounts.action.refreshUsage")}
                    title={signedOut ? t("accounts.sheet.signInFirst") : a.disabled ? t("accounts.sheet.refreshDisabledTitle") : t("accounts.action.refreshUsage")}
                    className="size-7 disabled:cursor-not-allowed disabled:opacity-45"
                    disabled={signedOut || refreshing || !s.act.refreshAccountUsage}
                    onClick={() => {
                      setRefreshing(true);
                      void refreshOne(a, s).finally(() => setRefreshing(false));
                    }}
                  >
                    <RefreshCw className={cn(refreshing && "animate-spin")} />
                  </IconButton>
                )}
              </span>
            }
          >
            {a.windows.length === 0 && (
              <span className="text-xs text-ac-muted">{signedOut ? t("accounts.sheet.usageResumes") : t("accounts.sheet.noUsageRead")}</span>
            )}
            {a.windows.map((w) => (
              <UsageWindowRow key={w.key} window={w} threshold={a.threshold} now={s.now} />
            ))}
            {hasReadout(history[a.id]) && (
              <div className="flex flex-col gap-1">
                <Sparkline values={history[a.id]} color={identityColor(a.color)} />
                <span className="text-[11px] text-ac-faint">{t("accounts.sheet.sparklineCaption")}</span>
              </div>
            )}
            {a.tool === "claude" ? (
              <div className="flex items-center justify-between gap-3 rounded-md border border-ac-line px-3 py-2">
                <span className="text-xs text-ac-muted">{t("accounts.sheet.freeResetNote")}</span>
                <Button size="sm" variant="ghost" disabled={!s.act.openUsagePage} onClick={() => attempt(s, s.act.openUsagePage?.(a.id), t("accounts.actions.openClaudeFailed"))}>
                  <ExternalLink /> {t("accounts.sheet.check")}
                </Button>
              </div>
            ) : a.resetCredits != null ? (
              <div className="flex items-center justify-between gap-3 rounded-md border border-ac-line px-3 py-2">
                <span className="text-xs text-ac-muted">{tp("accounts.sheet.resetCredits", a.resetCredits)}</span>
                <Button size="sm" variant="ghost" disabled={!a.resetCredits} onClick={() => confirmRedeem(a, s)}>
                  {t("accounts.actions.redeemOne")}
                </Button>
              </div>
            ) : null}
          </SheetSection>
        )}

        <SheetSection id="account-edit" title={t("accounts.sheet.editTitle")}>
          <div className="flex flex-col gap-1.5">
            <label className="ac-caps" htmlFor="acc-name">
              {t("accounts.name.label")}
            </label>
            <TextInput
              id="acc-name"
              mono
              className="h-9"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
            <span className={cn("text-[11px]", nameProblem(name) && name.trim() !== a.name ? "text-ac-warn-text" : "text-ac-faint")}>
              {(name.trim() !== a.name && nameProblem(name)) || t("accounts.sheet.renameHint")}
            </span>
          </div>
          <ColourPicker value={color} onChange={setColor} />
          <TagPicker value={label} onChange={setLabel} />
          <PoolsPicker value={pools} onChange={setPools} />
        </SheetSection>

        <SheetSection title={t("accounts.sheet.dangerZone")}>
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-ac-muted">{t("accounts.sheet.removeNote")}</span>
            <Button size="sm" variant="danger" onClick={() => confirmRemove(a, s)}>
              <Trash2 /> {t("accounts.sheet.removeButton")}
            </Button>
          </div>
        </SheetSection>

        {/* Last in the sheet (owner, 2026-11-26): the running sessions; older ones ten at a time on request. */}
        <SheetSection title={t("accounts.sheet.sessions", { count: sessions.length })}>
          {sessions.length ? (
            <div className="flex flex-col gap-1.5">
              {active.length === 0 && <p className="text-xs text-ac-faint">{t("accounts.sheet.noActiveSessions")}</p>}
              {[...active, ...older.slice(0, olderShown)].map((x) => (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => s.open({ kind: "session", id: x.id })}
                  className="flex items-center gap-2.5 rounded-md px-1 py-1 text-left text-xs hover:bg-ac-raise"
                >
                  <SessionStateIcon state={x.state} />
                  <span className="min-w-0 flex-1 truncate text-ac-text">
                    {x.project} · {x.title}
                  </span>
                  <span className="text-ac-faint">{ago(x.lastActiveAt, s.now)}</span>
                </button>
              ))}
              {older.length > olderShown && (
                <button type="button" onClick={() => setOlderShown((n) => n + OLDER_STEP)} className="self-start px-1 py-1 text-xs text-ac-brand-text hover:underline">
                  {tp("accounts.sheet.showOlder", Math.min(OLDER_STEP, older.length - olderShown))}
                </button>
              )}
            </div>
          ) : (
            <p className="text-xs text-ac-faint">{t("accounts.sheet.noSessions")}</p>
          )}
        </SheetSection>
      </div>
    </Sheet>
  );
}
