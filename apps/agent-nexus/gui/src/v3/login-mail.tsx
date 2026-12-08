/**
 * Settings › Login mail (owner, 2026-11-29): where `agent-nexus login` waits
 * for Claude's login mail. Mail on this Mac (Apple Mail's own accounts, nothing
 * to type) is the easy way; any IMAP mailbox with a password works too, and
 * Microsoft / Google sign-in appear once Agent Nexus ships its own app.
 *
 * A password typed here goes to the CLI on stdin and into the keychain; the page
 * never keeps one after the add ends, and never shows a stored one.
 */

import { useEffect, useState, type ReactNode } from "react";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import { Check, Mail, Plus, Trash2 } from "lucide-react";

import { t, type TKey } from "../i18n/index.js";
import * as ipc from "../ipc.js";
import type { BuiltInApps, MailAddEvent, MailAppState, MailboxKind, MailboxRow, MailboxSpec } from "../ipc.js";
import { Button } from "../ui/Button.js";
import { Select } from "../ui/Select.js";
import { TextInput } from "../ui/TextInput.js";
import { CheckBox, Chip } from "./kit.js";
import { Group, Row } from "./settings.js";

/** IMAP servers people actually use; "other" asks for the server. Hints say where the password comes from. */
export const IMAP_PROVIDERS: { value: string; name: string | null; hintKey: TKey }[] = [
  { value: "gmail", name: "Gmail", hintKey: "loginMail.provider.gmail.hint" },
  { value: "icloud", name: "iCloud Mail", hintKey: "loginMail.provider.icloud.hint" },
  { value: "gmx", name: "GMX", hintKey: "loginMail.provider.gmx.hint" },
  { value: "webde", name: "WEB.DE", hintKey: "loginMail.provider.webde.hint" },
  { value: "yahoo", name: "Yahoo Mail", hintKey: "loginMail.provider.yahoo.hint" },
  { value: "firemail", name: "Firemail", hintKey: "loginMail.provider.firemail.hint" },
  { value: "outlook", name: "Outlook / Microsoft 365", hintKey: "loginMail.provider.outlook.hint" },
  { value: "other", name: null, hintKey: "loginMail.provider.other.hint" },
];

/** A provider's name in the picker: product names stay as they are, "other" is translated. */
const providerLabel = (p: { name: string | null }) => p.name ?? t("loginMail.provider.other.label");

export const NO_BUILTIN: BuiltInApps = { microsoft: false, google: false };

const kindLabel = (k: MailboxKind): string => (k === "mail-app" ? t("loginMail.kind.mailApp") : k === "microsoft" ? "Microsoft 365 / Outlook" : k === "google" ? "Gmail" : t("loginMail.kind.imap"));

const Card = ({ children }: { children: ReactNode }) => <div className="rounded-[10px] border border-ac-line bg-ac-panel px-4">{children}</div>;

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-ac-soft">{label}</span>
      <div className="mt-1">{children}</div>
      {hint && <span className="mt-1 block text-[11px] text-ac-muted">{hint}</span>}
    </label>
  );
}

/** The IMAP form's state; the password is cleared when the add ends, either way. */
export interface ImapDraft {
  provider: string;
  user: string;
  password: string;
  host: string;
  port: string;
  tls: boolean;
}
export const EMPTY_IMAP: ImapDraft = { provider: "gmail", user: "", password: "", host: "", port: "993", tls: true };

export function imapSpec(d: ImapDraft): MailboxSpec | null {
  if (!d.user.trim() || !d.password) return null;
  if (d.provider !== "other") return { kind: "imap", preset: d.provider, host: "", port: 993, tls: true, user: d.user, password: d.password };
  const port = Number(d.port);
  if (!d.host.trim() || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return { kind: "imap", preset: null, host: d.host, port, tls: d.tls, user: d.user, password: d.password };
}

type Pending = { state: "idle" } | { state: "busy"; text: string; url?: string } | { state: "error"; message: string } | { state: "added"; name: string };

/** The page, wired to the CLI. */
export function LoginMailSettings() {
  const [list, setList] = useState<ipc.MailboxList | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [lacking, setLacking] = useState(false);
  const reload = () =>
    ipc
      .listMailboxes()
      .then((l) => (setList(l), setFailed(null)))
      .catch((e) => (e instanceof ipc.CliLacksCommand ? setLacking(true) : setFailed(e instanceof Error ? e.message : String(e))));
  useEffect(() => void reload(), []);
  return (
    <LoginMailView
      rows={list?.mailboxes ?? null}
      apps={list?.builtIn ?? NO_BUILTIN}
      mailApp={list?.mailApp ?? null}
      failed={failed}
      lacking={lacking}
      on={{
        add: async (spec, onEvent) => {
          const last = await ipc.addMailbox(spec, onEvent);
          await reload();
          return last;
        },
        test: (id) => ipc.testMailbox(id),
        remove: async (id) => (await ipc.removeMailbox(id), await reload()),
        openUrl: (url) => void shellOpen(url).catch(() => {}),
      }}
    />
  );
}

export interface LoginMailActions {
  add: (spec: MailboxSpec, onEvent: (e: MailAddEvent) => void) => Promise<MailAddEvent>;
  test: (id: string) => Promise<{ ok: true; detail?: string } | { ok: false; message: string }>;
  remove: (id: string) => Promise<void>;
  openUrl: (url: string) => void;
}

/** The page as drawn: the mailboxes, then the ways to add one. Pure of IPC, for the tests and the canvas. */
export function LoginMailView({
  rows,
  apps = NO_BUILTIN,
  mailApp = null,
  failed = null,
  lacking = false,
  on,
}: {
  rows: MailboxRow[] | null;
  apps?: BuiltInApps;
  mailApp?: MailAppState | null;
  failed?: string | null;
  /** The CLI has no `mail` (older-cli.ts): nothing to read, nothing to add. */
  lacking?: boolean;
  on: LoginMailActions;
}) {
  return (
    <>
      <Group
        title={t("loginMail.group.title")}
        detail={t("loginMail.group.detail")}
      >
        {lacking ? (
          <p className="text-xs text-ac-muted">{t("settings.loginMail.lacking")}</p>
        ) : failed ? (
          <p className="text-xs text-ac-muted">{t("loginMail.readFailed", { error: failed })}</p>
        ) : rows === null ? (
          <p className="text-xs text-ac-muted">{t("loginMail.reading")}</p>
        ) : (
          <Card>
            {rows.length === 0 ? (
              <Row title={t("loginMail.none.title")} detail={t("loginMail.none.detail")}>
                <span />
              </Row>
            ) : (
              rows.map((r) => <MailboxLine key={r.id} r={r} mailApp={mailApp} on={on} />)
            )}
          </Card>
        )}
      </Group>
      {rows !== null && !failed && !lacking && <AddMailbox rows={rows} apps={apps} on={on} />}
    </>
  );
}

function mailAppDetail(s: MailAppState | null): string {
  if (!s) return t("loginMail.mailApp.default");
  if (s.error) return s.error;
  if (!s.running || !s.accounts) return t("loginMail.mailApp.notRunning");
  return s.accounts.length ? t("loginMail.mailApp.accounts", { accounts: s.accounts.join(", ") }) : t("loginMail.mailApp.noAccount");
}

function MailboxLine({ r, mailApp, on }: { r: MailboxRow; mailApp: MailAppState | null; on: LoginMailActions }) {
  const [test, setTest] = useState<{ ok: boolean; message?: string } | "busy" | null>(null);
  const appMail = r.kind === "mail-app";
  const title = appMail ? kindLabel("mail-app") : (r.address ?? r.id);
  const detail = appMail ? mailAppDetail(mailApp) : r.kind === "imap" ? `IMAP · ${r.user} · ${r.host}:${r.port}` : kindLabel(r.kind);
  return (
    <div className="border-b border-ac-line py-3 last:border-b-0" data-mailbox={r.id}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] text-ac-text">
            <Mail className="size-3.5 shrink-0 text-ac-muted" aria-hidden="true" />
            <span className="truncate">{title}</span>
            {!r.signedIn && (
              <Chip kind="status" tone="warn">
                {t("loginMail.line.notSignedIn")}
              </Chip>
            )}
          </div>
          <div className="mt-0.5 text-xs text-ac-muted">{detail}</div>
          {test && test !== "busy" && <div className={test.ok ? "mt-1 text-xs text-ac-ok" : "mt-1 text-xs text-ac-warn"}>{test.ok ? (test.message ?? t("loginMail.line.works")) : test.message}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="sm"
            disabled={test === "busy"}
            onClick={() => (setTest("busy"), void on.test(r.id).then((res) => setTest(res.ok ? { ok: true, message: res.detail ? `${res.detail}.` : undefined } : { ok: false, message: res.message })))}
          >
            {test === "busy" ? t("loginMail.line.testing") : t("loginMail.line.test")}
          </Button>
          <Button size="sm" variant="ghost" aria-label={t("loginMail.line.remove", { name: title })} onClick={() => void on.remove(r.id)}>
            <Trash2 />
          </Button>
        </div>
      </div>
    </div>
  );
}

function AddMailbox({ rows, apps, on }: { rows: MailboxRow[]; apps: BuiltInApps; on: LoginMailActions }) {
  const [pending, setPending] = useState<Pending>({ state: "idle" });
  const [imapOpen, setImapOpen] = useState(false);
  const [d, setD] = useState<ImapDraft>(EMPTY_IMAP);
  const set = (patch: Partial<ImapDraft>) => setD((x) => ({ ...x, ...patch }));
  const busy = pending.state === "busy";
  const hasMailApp = rows.some((r) => r.kind === "mail-app");
  const provider = IMAP_PROVIDERS.find((p) => p.value === d.provider) ?? IMAP_PROVIDERS[0]!;
  const spec = imapSpec(d);

  const run = async (s: MailboxSpec, text: string) => {
    setPending({ state: "busy", text });
    const last = await on
      .add(s, (e) => {
        if (e.event === "open-url") (on.openUrl(e.url), setPending({ state: "busy", text: t("loginMail.busy.finishInBrowser"), url: e.url }));
        else if (e.event === "info") setPending((p) => (p.state === "busy" ? { ...p, text: e.text } : p));
      })
      .catch((e: unknown): MailAddEvent => ({ event: "error", message: e instanceof Error ? e.message : String(e) }));
    // The password leaves the page whatever the outcome.
    setD((x) => ({ ...x, password: "" }));
    if (last.event === "done") {
      setPending({ state: "added", name: last.mailbox.kind === "mail-app" ? kindLabel("mail-app") : (last.mailbox.address ?? last.mailbox.id) });
      if (s.kind === "imap") (setD(EMPTY_IMAP), setImapOpen(false));
    } else setPending({ state: "error", message: last.event === "error" ? last.message : t("loginMail.noAnswer") });
  };

  return (
    <Group title={t("loginMail.add.title")} detail={t("loginMail.add.detail")}>
      <Card>
        {!hasMailApp && (
          <Row title={t("loginMail.kind.mailApp")} detail={t("loginMail.add.mac.detail")}>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void run({ kind: "mail-app" }, t("loginMail.busy.askingMail"))}>
              {t("loginMail.add.mac.button")}
            </Button>
          </Row>
        )}
        {apps.microsoft && (
          <Row title={t("loginMail.add.microsoft.title")} detail={t("loginMail.add.microsoft.detail")}>
            <Button size="sm" disabled={busy} onClick={() => void run({ kind: "microsoft" }, t("loginMail.busy.openingMicrosoft"))}>
              {t("loginMail.add.signIn")}
            </Button>
          </Row>
        )}
        {apps.google && (
          <Row title={t("loginMail.add.google.title")} detail={t("loginMail.add.google.detail")}>
            <Button size="sm" disabled={busy} onClick={() => void run({ kind: "google" }, t("loginMail.busy.openingGoogle"))}>
              {t("loginMail.add.signIn")}
            </Button>
          </Row>
        )}
        <Row title={t("loginMail.add.imap.title")} detail={t("loginMail.add.imap.detail")}>
          <Button size="sm" disabled={busy} aria-expanded={imapOpen} onClick={() => setImapOpen(!imapOpen)}>
            {imapOpen ? t("loginMail.add.cancel") : t("loginMail.add.open")}
          </Button>
        </Row>
        {imapOpen && (
          <div className="space-y-3 border-b border-ac-line pb-4 last:border-b-0">
            <Field label={t("loginMail.field.provider")} hint={t(provider.hintKey)}>
              <Select value={d.provider} onChange={(v) => set({ provider: v })} options={IMAP_PROVIDERS.map((p) => ({ value: p.value, label: providerLabel(p) }))} />
            </Field>
            {d.provider === "other" && (
              <div className="grid grid-cols-[1fr_96px_auto] items-end gap-3">
                <Field label={t("loginMail.field.imapServer")}>
                  <TextInput mono value={d.host} onChange={(e) => set({ host: e.target.value })} placeholder={t("loginMail.field.hostPlaceholder")} aria-label={t("loginMail.field.imapServer")} />
                </Field>
                <Field label={t("loginMail.field.port")}>
                  <TextInput mono inputMode="numeric" value={d.port} onChange={(e) => set({ port: e.target.value })} aria-label={t("loginMail.field.port")} />
                </Field>
                <div className="mb-2 text-xs text-ac-soft">
                  <CheckBox checked={d.tls} onChange={() => set({ tls: !d.tls })} label={t("loginMail.field.tls")}>
                    {t("loginMail.field.tls")}
                  </CheckBox>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("loginMail.field.address")}>
                <TextInput value={d.user} onChange={(e) => set({ user: e.target.value })} placeholder={t("loginMail.field.addressPlaceholder")} autoComplete="off" aria-label={t("loginMail.field.address")} />
              </Field>
              <Field label={t("loginMail.field.password")}>
                <TextInput type="password" autoComplete="off" value={d.password} onChange={(e) => set({ password: e.target.value })} aria-label={t("loginMail.field.password")} />
              </Field>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" disabled={!spec || busy} onClick={() => spec && void run(spec, t("loginMail.busy.signingIn"))}>
                <Plus /> {t("loginMail.add.submit")}
              </Button>
            </div>
          </div>
        )}
      </Card>
      {pending.state === "busy" && (
        <p className="mt-2 text-xs text-ac-soft" role="status">
          {pending.text}{" "}
          {pending.url && (
            <button type="button" className="text-ac-brand underline" onClick={() => on.openUrl(pending.url!)}>
              {t("loginMail.add.openAgain")}
            </button>
          )}
        </p>
      )}
      {pending.state === "error" && (
        <p className="mt-2 text-xs text-ac-warn" role="alert">
          {pending.message}
        </p>
      )}
      {pending.state === "added" && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-ac-ok" role="status">
          <Check className="size-3.5" /> {t("loginMail.add.done", { name: pending.name })}
        </p>
      )}
    </Group>
  );
}
