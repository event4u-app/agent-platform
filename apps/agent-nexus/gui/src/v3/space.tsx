/**
 * The Space page (road-to-a-memory-that-travels-with-its-owner 3.1–3.3): Agent Space's entries in four tabs —
 * Notes, To-dos, Handed, Shared — read with `space status` and `space list` when the page opens and on Refresh,
 * never in the background. Nothing is kept: no store, no localStorage, no log of entry text; the page's memory
 * goes with it. Without Agent Space the page is one install card; when it cannot answer, one neutral row.
 *
 * Each action is one CLI call and a cancel makes none: quick capture (`space add`, the body on stdin), Done and
 * Drop, Give to session (`space show`, a preview, then the session's input field — the person sends), Give to repo
 * (`space hand` as a preview, then once more with `--confirm`).
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BookMarked, FolderGit2, MessageSquarePlus, Plus, RefreshCw } from "lucide-react";

import { t, tp, type TKey } from "../i18n/index.js";
import { cn } from "../lib/utils.js";
import { CopyButton } from "../ui/CopyButton.js";
import { Dialog } from "../ui/Overlay.js";
import { Segmented } from "../ui/Segmented.js";
import { TextInput } from "../ui/TextInput.js";
import { Act, Chip } from "./kit.js";
import { PageBody } from "./pages.js";
import {
  SPACE_INTENTS,
  captureTitle,
  type SpaceAnswer,
  type SpaceBinding,
  type SpaceCaptureKind,
  type SpaceEntry,
  type SpaceFailure,
  type SpaceFinding,
  type SpaceHand,
  type SpaceIntent,
  type SpaceList,
  type SpaceShown,
  type SpaceStatus,
  type SpaceTaint,
} from "../space-bridge.js";

/** The calls the page makes (ipc.ts in the window; a fake in tests). */
export interface SpaceApi {
  status: () => Promise<SpaceAnswer<SpaceStatus>>;
  list: () => Promise<SpaceAnswer<SpaceList>>;
  show: (id: string) => Promise<SpaceAnswer<SpaceShown>>;
  add: (a: { kind: SpaceCaptureKind; title: string; body: string; taint?: SpaceTaint }) => Promise<SpaceAnswer<SpaceEntry>>;
  act: (id: string, act: "done" | "drop") => Promise<SpaceAnswer<SpaceEntry>>;
  /** A preview without `confirm`; the copy with it, refused (exit 3) when the entry changed since the preview whose hash it carries. */
  hand: (id: string, repo: string, as: SpaceIntent, confirm?: { ifHash: string }) => Promise<SpaceAnswer<SpaceHand>>;
}

/** An open chat a Space entry can be given to. */
export interface SpaceSessionTarget {
  key: string;
  title: string;
}

export type SpaceTab = "notes" | "todos" | "handed" | "shared";

/** The entries of one tab. Pure. */
export function inTab(entries: readonly SpaceEntry[], tab: SpaceTab): SpaceEntry[] {
  if (tab === "notes") return entries.filter((e) => e.kind === "note" && e.zone === "items");
  if (tab === "todos") return entries.filter((e) => e.kind === "todo");
  if (tab === "handed") return entries.filter((e) => e.handed.length > 0);
  return entries.filter((e) => e.zone === "shared");
}

const known = <K extends string>(prefix: string, v: string, keys: readonly K[]): string => (keys.includes(v as K) ? t(`${prefix}.${v}` as TKey) : v);
const kindLabel = (k: string) => known("space.kind", k, ["note", "todo", "project", "product", "knowledge"]);
const stateLabel = (s: string) => known("space.state", s, ["open", "done", "dropped"]);
const copyLabel = (s: string) => known("space.copy", s, ["present", "consumed", "gone", "elsewhere"]);
const taintLabel = (s: string | null) => (s === null ? t("space.taint.none") : known("space.taint", s, ["session", "mail", "chat", "agent"]));
const intentLabel = (s: string) => known("space.repo.intent", s, SPACE_INTENTS);

export function bindingLabel(b: SpaceBinding | null): string {
  if (!b) return t("space.binding.none");
  if ("project" in b) return t("space.binding.project", { id: b.project });
  if ("product" in b) return t("space.binding.product", { id: b.product });
  return t("space.binding.team");
}

const baseName = (p: string) => p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;

export type SpaceRefusalKind = "changed" | "guard" | "untracked" | "notFound" | "other";

/** What kind of no Agent Space said, by its exit code (docs/contracts/space-items.md § Exit codes) and, where one
 *  code covers several, its message. Pure. */
export function refusalKind(e: Extract<SpaceFailure, { reason: "refused" }>): SpaceRefusalKind {
  if (e.exit === 3) return "changed";
  if (e.exit === 4) return "guard";
  if (/ is not ignored in | is tracked in /.test(e.message)) return "untracked";
  if (e.exit === 1 && /^no (entry|vault|receipt)\b/.test(e.message)) return "notFound";
  return "other";
}

/** What a failure says on the page, in the person's language. Agent Space's own (English) message is never the main
 *  text; Problem shows it as secondary detail. */
export function failureText(e: SpaceFailure): string {
  if (e.reason === "refused") return t(`space.refusal.${refusalKind(e)}`);
  if (e.reason === "not-installed") return t("space.reason.not-installed", { install: e.install });
  return t(`space.reason.${e.reason}` as TKey);
}

function Findings({ findings }: { findings: readonly SpaceFinding[] }) {
  return (
    <ul className="mt-1 list-disc pl-5">
      {findings.map((f, i) => (
        <li key={i}>{t("space.finding", { kind: f.kind, rule: f.rule, line: f.line })}</li>
      ))}
    </ul>
  );
}

function Problem({ error }: { error: SpaceFailure }) {
  return (
    <div role="alert" className="rounded-md border border-ac-warn bg-ac-warn-tint px-3 py-2 text-xs text-ac-warn-text">
      <p>{failureText(error)}</p>
      {error.reason === "refused" && error.findings?.length ? <Findings findings={error.findings} /> : null}
      {error.reason === "refused" && error.message && (
        <details className="mt-1">
          <summary className="cursor-pointer">{t("space.refusal.detail")}</summary>
          <pre className="mt-1 whitespace-pre-wrap font-ac-mono text-xs">{error.message}</pre>
        </details>
      )}
    </div>
  );
}

/** Taint and binding, shown in every preview before text leaves Space. */
function Marks({ taint, binding }: { taint: string | null; binding: SpaceBinding | null }) {
  return (
    <dl className="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1 text-xs">
      <dt className="text-ac-muted">{t("space.taint.label")}</dt>
      <dd className="text-ac-text">{taintLabel(taint)}</dd>
      <dt className="text-ac-muted">{t("space.binding.label")}</dt>
      <dd className="text-ac-text">{bindingLabel(binding)}</dd>
    </dl>
  );
}

const FIELD = "w-full rounded-md border border-ac-line bg-ac-bg px-2 py-1.5 text-[13px] text-ac-text";

/** The capture form: on the page (quick capture) and in File in Space. One `space add` on Save; Cancel makes none. */
export function SpaceCapture({ api, initial, onSaved, onCancel }: { api: Pick<SpaceApi, "add">; initial?: { kind: SpaceCaptureKind; title: string; body: string; taint?: SpaceTaint }; onSaved: (e: SpaceEntry) => void; onCancel: () => void }) {
  const [kind, setKind] = useState<SpaceCaptureKind>(initial?.kind ?? "note");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SpaceFailure | "title" | null>(null);
  const taint = initial?.taint;
  const save = async () => {
    const clean = captureTitle(title);
    if (!clean) return setError("title");
    setBusy(true);
    setError(null);
    const r = await api.add({ kind, title: clean, body, ...(taint ? { taint } : {}) });
    setBusy(false);
    if (r.ok) onSaved(r.value);
    else setError(r.error);
  };
  return (
    <div className="space-y-3">
      <Segmented size="sm" label={t("space.capture.kind")} value={kind} onChange={setKind} options={[{ value: "note", label: t("space.kind.note") }, { value: "todo", label: t("space.kind.todo") }]} />
      <label className="block text-xs text-ac-muted">
        {t("space.capture.titleField")}
        <TextInput className="mt-1 w-full" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="block text-xs text-ac-muted">
        {t("space.capture.body")}
        <textarea rows={6} className={cn(FIELD, "mt-1 resize-y font-ac-mono")} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      {taint && <p className="text-xs text-ac-muted">{t("space.capture.tainted")}</p>}
      {error === "title" && <p role="alert" className="text-xs text-ac-warn-text">{t("space.capture.needTitle")}</p>}
      {error && error !== "title" && <Problem error={error} />}
      <div className="flex justify-end gap-2">
        <Act kind="ghost" onClick={onCancel}>
          {t("space.capture.cancel")}
        </Act>
        <Act kind="primary" disabled={busy} onClick={() => void save()}>
          {busy ? t("space.capture.saving") : t("space.capture.save")}
        </Act>
      </div>
    </div>
  );
}

/** File in Space from a chat message: the capture form in a dialog, prefilled, the text marked as from a session. */
export function SpaceCaptureDialog({ api, initial, onClose, onSaved }: { api: Pick<SpaceApi, "add">; initial: { kind: SpaceCaptureKind; title: string; body: string; taint?: SpaceTaint }; onClose: () => void; onSaved?: (e: SpaceEntry) => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("space.capture.fileTitle")}>
      <SpaceCapture api={api} initial={initial} onCancel={onClose} onSaved={(e) => (onSaved?.(e), onClose())} />
    </Dialog>
  );
}

/** The text a session gets: title, then body. Pure. */
export const sessionText = (s: Pick<SpaceShown, "title" | "body">): string => [s.title, s.body.trim()].filter(Boolean).join("\n\n");

function GiveSessionDialog({ api, entry, sessions, give, onClose }: { api: SpaceApi; entry: SpaceEntry; sessions: readonly SpaceSessionTarget[]; give: (key: string, text: string) => void; onClose: () => void }) {
  const [shown, setShown] = useState<SpaceAnswer<SpaceShown> | null>(null);
  const [target, setTarget] = useState(sessions[0]?.key ?? "");
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void api.show(entry.id).then(setShown);
  }, [api, entry.id]);
  const text = shown?.ok ? sessionText(shown.value) : "";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("space.give.title")}
      footer={
        <>
          <Act kind="ghost" onClick={onClose}>
            {t("space.capture.cancel")}
          </Act>
          {shown?.ok && sessions.length > 0 && (
            <Act kind="primary" onClick={() => (give(target, text), onClose())}>
              {t("space.give.confirm")}
            </Act>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {!shown && <p className="text-xs text-ac-muted">{t("space.give.reading")}</p>}
        {shown && !shown.ok && <Problem error={shown.error} />}
        {shown?.ok && (
          <>
            <Marks taint={shown.value.taint} binding={shown.value.binding} />
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-ac-line bg-ac-bg p-2 font-ac-mono text-xs text-ac-text">{text}</pre>
            {sessions.length ? (
              <label className="block text-xs text-ac-muted">
                {t("space.give.session")}
                <select className={cn(FIELD, "mt-1")} value={target} onChange={(e) => setTarget(e.target.value)}>
                  {sessions.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p className="text-xs text-ac-warn-text">{t("space.give.noSession")}</p>
            )}
            <p className="text-xs text-ac-muted">{t("space.give.hint")}</p>
          </>
        )}
      </div>
    </Dialog>
  );
}

function GiveRepoDialog({ api, entry, repos, onClose, onHanded }: { api: SpaceApi; entry: SpaceEntry; repos: readonly string[]; onClose: () => void; onHanded: (h: SpaceHand) => void }) {
  const [repo, setRepo] = useState(repos[0] ?? "");
  const [as, setAs] = useState<SpaceIntent>(entry.kind === "todo" ? "todo" : entry.kind === "knowledge" ? "knowledge" : "note");
  const [preview, setPreview] = useState<SpaceAnswer<SpaceHand> | "reading" | null>(null);
  const [done, setDone] = useState<SpaceAnswer<SpaceHand> | "writing" | null>(null);
  // Each preview request has a token; a new choice of repository or intent moves it on, so a late answer to an
  // earlier choice is dropped instead of shown under the current pickers.
  const asked = useRef(0);
  const pick = (f: () => void) => (f(), asked.current++, setPreview(null), setDone(null));
  const ask = async () => {
    const n = ++asked.current;
    setPreview("reading");
    setDone(null);
    const r = await api.hand(entry.id, repo, as);
    if (n === asked.current) setPreview(r);
  };
  const p = preview && preview !== "reading" && preview.ok ? preview.value : null;
  const intent = p && (SPACE_INTENTS as readonly string[]).includes(p.intent) ? (p.intent as SpaceIntent) : null;
  // The confirm hands over what the shown preview names (its repository, intent and entry hash), never the pickers' values.
  const canConfirm = !!p && !!intent && !!p.entryHash && p.guard.ok && !p.already && done === null;
  const confirm = async () => {
    if (!p || !intent || !p.entryHash) return;
    setDone("writing");
    const r = await api.hand(entry.id, p.repo, intent, { ifHash: p.entryHash });
    // Changed since the preview (exit 3): that preview is stale; a fresh one is offered.
    if (!r.ok && r.error.reason === "refused" && refusalKind(r.error) === "changed") setPreview(null);
    setDone(r);
    if (r.ok && r.value.written) onHanded(r.value);
  };
  const stale = done && done !== "writing" && !done.ok && done.error.reason === "refused" && refusalKind(done.error) === "changed";
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("space.repo.title")}
      footer={
        <>
          <Act kind="ghost" onClick={onClose}>
            {t("space.capture.cancel")}
          </Act>
          {!p && repo && (
            <Act kind="secondary" disabled={preview === "reading"} onClick={() => void ask()}>
              {stale ? t("space.repo.previewAgain") : t("space.repo.preview")}
            </Act>
          )}
          {canConfirm && (
            <Act kind="primary" onClick={() => void confirm()}>
              {t("space.repo.confirm")}
            </Act>
          )}
        </>
      }
    >
      <div className="space-y-3">
        {repos.length ? (
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-ac-muted">
              {t("space.repo.repo")}
              <select className={cn(FIELD, "mt-1")} value={repo} onChange={(e) => pick(() => setRepo(e.target.value))}>
                {repos.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs text-ac-muted">
              {t("space.repo.intent")}
              <select className={cn(FIELD, "mt-1")} value={as} onChange={(e) => pick(() => setAs(e.target.value as SpaceIntent))}>
                {SPACE_INTENTS.map((i) => (
                  <option key={i} value={i}>
                    {intentLabel(i)}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <p className="text-xs text-ac-warn-text">{t("space.repo.noRepo")}</p>
        )}
        <p className="text-xs text-ac-muted">{t("space.repo.hint")}</p>
        {preview === "reading" && <p className="text-xs text-ac-muted">{t("space.repo.previewing")}</p>}
        {preview && preview !== "reading" && !preview.ok && <Problem error={preview.error} />}
        {p && (
          <>
            <dl className="grid grid-cols-[90px_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-ac-muted">{t("space.repo.file")}</dt>
              <dd className="break-all font-ac-mono text-ac-text">{p.file}</dd>
              <dt className="text-ac-muted">{t("space.repo.intent")}</dt>
              <dd className="text-ac-text">{intentLabel(p.intent)}</dd>
            </dl>
            <Marks taint={p.taint} binding={p.binding} />
            {!p.guard.ok && (
              <div role="alert" className="rounded-md border border-ac-warn bg-ac-warn-tint px-3 py-2 text-xs text-ac-warn-text">
                <p>{t("space.repo.guardHit")}</p>
                <Findings findings={p.guard.findings} />
              </div>
            )}
            {p.already && <p className="text-xs text-ac-text">{t("space.repo.already", { intent: intentLabel(p.intent) })}</p>}
            {!p.already && p.guard.ok && !p.entryHash && <p className="text-xs text-ac-warn-text">{t("space.repo.noHash")}</p>}
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-ac-line bg-ac-bg p-2 font-ac-mono text-xs text-ac-text">{p.preview}</pre>
          </>
        )}
        {done && done !== "writing" && !done.ok && <Problem error={done.error} />}
        {done && done !== "writing" && done.ok && (done.value.written ? <p role="status" className="text-xs text-ac-ok-text">{t("space.repo.written", { file: done.value.file })}</p> : <p className="text-xs text-ac-text">{t("space.repo.already", { intent: intentLabel(done.value.intent) })}</p>)}
      </div>
    </Dialog>
  );
}

function Row({ e, tab, giveToSession, on }: { e: SpaceEntry; tab: SpaceTab; giveToSession: boolean; on: { act: (e: SpaceEntry, a: "done" | "drop") => void; session: (e: SpaceEntry) => void; repo: (e: SpaceEntry) => void } }) {
  return (
    <div className="flex items-start gap-3 border-b border-ac-line px-3 py-2.5 last:border-b-0 hover:bg-ac-raise">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-ac-text">{e.title}</span>
          {e.state !== "open" && <Chip>{stateLabel(e.state)}</Chip>}
        </div>
        <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-ac-muted">
          <span>{kindLabel(e.kind)}</span>
          <span>{bindingLabel(e.binding)}</span>
          {e.due && <span>{t("space.due", { date: e.due })}</span>}
        </div>
        {tab === "handed" && (
          <ul className="mt-1 space-y-0.5">
            {e.handed.map((h) => (
              <li key={h.handoff} className="flex min-w-0 items-center gap-2 text-xs text-ac-soft">
                <FolderGit2 className="size-3 shrink-0" />
                <span className="truncate" title={h.repo ?? undefined}>
                  {t("space.copy.to", { repo: h.repo ? baseName(h.repo) : t("space.copy.unknownRepo"), intent: h.intent ? intentLabel(h.intent) : "—" })}
                </span>
                <Chip>{copyLabel(h.state)}</Chip>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {e.kind === "todo" && e.state === "open" && (
          <>
            <Act kind="ghost" onClick={() => on.act(e, "done")}>
              {t("space.act.done")}
            </Act>
            <Act kind="ghost" onClick={() => on.act(e, "drop")}>
              {t("space.act.drop")}
            </Act>
          </>
        )}
        {giveToSession && (
          <Act kind="ghost" onClick={() => on.session(e)}>
            <MessageSquarePlus /> {t("space.act.session")}
          </Act>
        )}
        <Act kind="ghost" onClick={() => on.repo(e)}>
          <FolderGit2 /> {t("space.act.repo")}
        </Act>
      </div>
    </div>
  );
}

type Read = { phase: "reading" } | { phase: "absent"; install: string } | { phase: "error"; error: SpaceFailure } | { phase: "ready"; list: SpaceList };

/** The install card: the install line, copyable, and one line of why. Nothing else is on the page. */
export function SpaceInstallCard({ install, onCheck }: { install: string; onCheck: () => void }) {
  return (
    <div className="rounded-[10px] border border-ac-line bg-ac-panel p-5">
      <div className="flex items-center gap-2 text-[15px] font-semibold text-ac-text">
        <BookMarked className="size-4" /> {t("space.install.title")}
      </div>
      <p className="mt-1 text-[13px] text-ac-muted">{t("space.install.detail")}</p>
      <div className="mt-3 flex items-center gap-2 rounded-md border border-ac-line bg-ac-bg px-3 py-2">
        <code className="min-w-0 flex-1 truncate font-ac-mono text-xs text-ac-text">{install}</code>
        <CopyButton text={install} label={t("space.install.copy")} />
      </div>
      <div className="mt-3">
        <Act kind="secondary" onClick={onCheck}>
          <RefreshCw /> {t("space.install.check")}
        </Act>
      </div>
    </div>
  );
}

export function SpacePage({ api, giveToSession, sessions, give, repos }: { api: SpaceApi; /** Settings › General: Give Space entries to a session (off by default). */ giveToSession: boolean; sessions: readonly SpaceSessionTarget[]; /** Puts text into a session's input field; never sends. */ give: (key: string, text: string) => void; repos: readonly string[] }) {
  const [read, setRead] = useState<Read>({ phase: "reading" });
  const [tab, setTab] = useState<SpaceTab>("notes");
  const [capture, setCapture] = useState(false);
  const [dialog, setDialog] = useState<{ kind: "session" | "repo"; entry: SpaceEntry } | null>(null);
  const [rowError, setRowError] = useState<SpaceFailure | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    const live = () => n === seq.current;
    setRead({ phase: "reading" });
    const s = await api.status();
    if (!live()) return;
    if (!s.ok) return setRead({ phase: "error", error: s.error });
    if (!s.value.installed) return setRead({ phase: "absent", install: s.value.install });
    const l = await api.list();
    if (!live()) return;
    setRead(l.ok ? { phase: "ready", list: l.value } : { phase: "error", error: l.error });
  }, [api]);
  useEffect(() => void load(), [load]);
  // An action's answer updates the row it changed: no second read.
  const put = (e: SpaceEntry, keepHanded = true) =>
    setRead((r) => {
      if (r.phase !== "ready") return r;
      const at = r.list.entries.findIndex((x) => x.id === e.id);
      const next = at < 0 ? [e, ...r.list.entries] : r.list.entries.map((x, i) => (i === at ? { ...e, handed: keepHanded && x.handed.length ? x.handed : e.handed } : x));
      return { phase: "ready", list: { ...r.list, entries: next } };
    });
  const act = async (e: SpaceEntry, a: "done" | "drop") => {
    setRowError(null);
    const r = await api.act(e.id, a);
    if (r.ok) put(r.value);
    else setRowError(r.error);
  };
  const handed = (e: SpaceEntry, h: SpaceHand) =>
    put({ ...e, handed: [...e.handed.filter((x) => x.handoff !== h.handoff), { handoff: h.handoff, intent: h.intent, repo: h.repo, file: h.file, at: null, state: "present" }] }, false);

  const refresh = (
    <Act kind="secondary" onClick={() => void load()}>
      <RefreshCw /> {t("space.refresh")}
    </Act>
  );
  if (read.phase === "absent")
    return (
      <PageBody title={t("space.page.title")}>
        <SpaceInstallCard install={read.install} onCheck={() => void load()} />
      </PageBody>
    );
  let body: ReactNode;
  if (read.phase === "reading") body = <p className="px-3 py-6 text-center text-xs text-ac-muted">{t("space.reading")}</p>;
  else if (read.phase === "error")
    body = (
      <p role="status" className="rounded-[10px] border border-ac-line bg-ac-panel px-3 py-3 text-xs text-ac-muted">
        {t("space.unavailable", { reason: failureText(read.error) })}
      </p>
    );
  else {
    const entries = read.list.entries;
    const visible = inTab(entries, tab);
    const count = (x: SpaceTab) => inTab(entries, x).length;
    body = (
      <>
        <div className="mb-3 flex items-center gap-2">
          <Segmented
            size="sm"
            label={t("space.tabs")}
            value={tab}
            onChange={setTab}
            options={[
              { value: "notes", label: t("space.tab.notes", { count: count("notes") }) },
              { value: "todos", label: t("space.tab.todos", { count: count("todos") }) },
              { value: "handed", label: t("space.tab.handed", { count: count("handed") }) },
              { value: "shared", label: t("space.tab.shared", { count: count("shared") }) },
            ]}
          />
          <span className="ml-auto" />
          {!capture && (
            <Act kind="accent" onClick={() => setCapture(true)}>
              <Plus /> {t("space.capture.open")}
            </Act>
          )}
        </div>
        {capture && (
          <div className="mb-3 rounded-[10px] border border-ac-line bg-ac-panel p-4">
            <SpaceCapture api={api} initial={{ kind: tab === "todos" ? "todo" : "note", title: "", body: "" }} onCancel={() => setCapture(false)} onSaved={(e) => (put(e), setCapture(false))} />
          </div>
        )}
        {rowError && (
          <div className="mb-3">
            <Problem error={rowError} />
          </div>
        )}
        {read.list.unreadable > 0 && <p className="mb-3 text-xs text-ac-warn-text">{tp("space.unreadable", read.list.unreadable)}</p>}
        <div className="overflow-hidden rounded-[10px] border border-ac-line bg-ac-panel">
          {visible.map((e) => (
            <Row key={e.id} e={e} tab={tab} giveToSession={giveToSession} on={{ act: (x, a) => void act(x, a), session: (x) => setDialog({ kind: "session", entry: x }), repo: (x) => setDialog({ kind: "repo", entry: x }) }} />
          ))}
          {!visible.length && <p className="px-3 py-6 text-center text-xs text-ac-muted">{t(`space.empty.${tab}` as TKey)}</p>}
        </div>
      </>
    );
  }
  return (
    <PageBody title={t("space.page.title")} sub={t("space.page.sub")} actions={refresh}>
      {body}
      {dialog?.kind === "session" && <GiveSessionDialog api={api} entry={dialog.entry} sessions={sessions} give={give} onClose={() => setDialog(null)} />}
      {dialog?.kind === "repo" && <GiveRepoDialog api={api} entry={dialog.entry} repos={repos} onClose={() => setDialog(null)} onHanded={(h) => handed(dialog.entry, h)} />}
    </PageBody>
  );
}
