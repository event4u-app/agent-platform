/** Settings › Clips › Other machines: paired hosts, a live look at one, and the collection sync (docs/contracts/clips.md § "Devices and collection merge (C9)"). */

import { useEffect, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { fmtNumber, t, tp, useLang } from "../i18n/index.js";
import * as ipc from "../ipc.js";
import type { ClipDeviceSynced, ClipRefusal, RemoteClipRow } from "../ipc.js";
import { Button } from "../ui/Button.js";
import { SettingGroup, SettingRow } from "../ui/Setting.js";
import { Switch } from "../ui/Switch.js";

const INPUT = "h-8 rounded-md border border-ac-line2 bg-ac-raise px-2 text-[13px] text-ac-text";

export interface DeviceDeps {
  list: () => Promise<string[]>;
  set: (action: "add" | "rm", host: string) => Promise<{ ok: true; devices: string[] } | ClipRefusal>;
  show: (host: string) => Promise<{ ok: true; clips: RemoteClipRow[] } | ClipRefusal>;
  sync: (host: string) => Promise<ClipDeviceSynced | ClipRefusal>;
  /** Whether a paired machine may type a clip as a draft into a session hosted here (`remote --json` clipDrafts). */
  drafts: () => Promise<boolean>;
  /** `remote clip-drafts on|off`; a refusal is thrown with the CLI's words. */
  setDrafts: (on: boolean) => Promise<void>;
}

const realDeps: DeviceDeps = { list: ipc.clipDevices, set: ipc.setClipDevice, show: (h) => ipc.showClipDevice(h), sync: ipc.syncClipDevice,
  drafts: async () => (await ipc.remoteStatus()).clipDrafts,
  setDrafts: ipc.setClipDrafts,
};

/** A CLI refusal in words; the CLI's own text beside it. */
function refusalText(r: ClipRefusal, host: string): ReactNode {
  const words: Record<string, string> = {
    off: t("clips.devices.err.off"),
    "not-paired": t("clips.devices.err.notPaired", { host }),
    "bad-host": t("clips.devices.err.badHost"),
    "no-ssh": t("clips.devices.err.noSsh"),
    "ssh-failed": t("clips.devices.err.unreachable", { host }),
    timeout: t("clips.devices.err.unreachable", { host }),
    "no-receiver": t("clips.devices.err.noReceiver", { host }),
    "too-many": t("clips.devices.err.tooMany"),
  };
  return (
    <>
      {words[r.reason] ?? t("clips.devices.err.other", { host })} {r.message && <span className="text-ac-muted">{t("clips.cliSaid", { text: r.message })}</span>}
    </>
  );
}

const kindLabel = (k: RemoteClipRow["kind"]) => t(k === "text" ? "clips.devices.kind.text" : k === "file" ? "clips.devices.kind.file" : "clips.devices.kind.image");

type View = { host: string; busy: true } | { host: string; rows: RemoteClipRow[] } | { host: string; synced: ClipDeviceSynced };

export function ClipDevices({ deps = realDeps }: { deps?: DeviceDeps }) {
  useLang();
  const [devices, setDevices] = useState<string[] | null>(null);
  const [lacking, setLacking] = useState(false);
  const [error, setError] = useState<ReactNode | null>(null);
  const [draft, setDraft] = useState("");
  const [view, setView] = useState<View | null>(null);
  const [drafts, setDrafts] = useState<boolean | null>(null);
  const [draftsBusy, setDraftsBusy] = useState(false);

  useEffect(() => {
    let live = true;
    deps.list().then(
      (d) => live && setDevices(d),
      (e: unknown) => live && (e instanceof ipc.CliLacksCommand ? setLacking(true) : setError(t("clips.devices.readFailed", { error: e instanceof Error ? e.message : String(e) }))),
    );
    return () => {
      live = false;
    };
  }, [deps]);

  useEffect(() => {
    let live = true;
    deps.drafts().then(
      (on) => live && setDrafts(on),
      (e: unknown) => live && setError(t("clips.devices.drafts.readFailed", { error: e instanceof Error ? e.message : String(e) })),
    );
    return () => {
      live = false;
    };
  }, [deps]);

  if (lacking) return <p className="px-1 text-[13px] text-ac-muted">{t("clips.devices.lacking")}</p>;

  const change = async (action: "add" | "rm", host: string) => {
    if (!ipc.validClipHost(host)) {
      setError(t("clips.devices.err.badHost"));
      return;
    }
    try {
      const r = await deps.set(action, host);
      if (!r.ok) return setError(refusalText(r, host));
      setError(null);
      setDevices(r.devices);
      if (action === "add") setDraft("");
      if (action === "rm" && view?.host === host) setView(null);
    } catch (e) {
      setError(t("clips.devices.err.other", { host }) + ` ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const ask = async (host: string, what: "show" | "sync") => {
    setError(null);
    setView({ host, busy: true });
    try {
      const r = what === "show" ? await deps.show(host) : await deps.sync(host);
      if (!r.ok) {
        setView(null);
        return setError(refusalText(r, host));
      }
      setView("clips" in r ? { host, rows: r.clips } : { host, synced: r });
    } catch (e) {
      setView(null);
      setError(t("clips.devices.err.other", { host }) + ` ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const toggleDrafts = async (on: boolean) => {
    setDraftsBusy(true);
    try {
      await deps.setDrafts(on);
      setError(null);
      setDrafts(on);
    } catch (e) {
      setError(e instanceof ipc.CliLacksCommand ? t("clips.devices.drafts.lacking") : t("clips.devices.drafts.failed", { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setDraftsBusy(false);
    }
  };

  const busy = view !== null && "busy" in view;
  const pair = () => void change("add", draft.trim());

  return (
    <>
      <SettingGroup title={t("clips.devices.title")} detail={t("clips.devices.hint")}>
        {devices && devices.length === 0 && <SettingRow title={<span className="text-ac-muted">{t("clips.devices.empty")}</span>} />}
        {(devices ?? []).map((host) => (
          <SettingRow key={host} title={<span className="font-ac-mono text-[12px]">{host}</span>}>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t("clips.devices.showLabel", { host })} onClick={() => void ask(host, "show")}>
              {t("clips.devices.show")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={t("clips.devices.syncLabel", { host })} onClick={() => void ask(host, "sync")}>
              {t("clips.devices.sync")}
            </Button>
            <Button size="sm" variant="ghost" aria-label={t("clips.devices.remove", { host })} onClick={() => void change("rm", host)}>
              <X />
            </Button>
          </SettingRow>
        ))}
        <SettingRow title={null}>
          <input
            aria-label={t("clips.devices.input")}
            placeholder={t("clips.devices.placeholder")}
            className={`${INPUT} w-64 font-ac-mono`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && pair()}
          />
          <Button size="sm" onClick={pair}>
            {t("clips.devices.add")}
          </Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup>
        <SettingRow title={t("clips.devices.drafts.title")} detail={t("clips.devices.drafts.hint")}>
          <Switch checked={drafts === true} disabled={drafts === null || draftsBusy} onChange={(v) => void toggleDrafts(v)} label={t("clips.devices.drafts.title")} />
        </SettingRow>
      </SettingGroup>
      {error && (
        <p role="alert" className="px-1 text-[13px] text-ac-alert-text">
          {error}
        </p>
      )}
      {view && "busy" in view && <p className="px-1 text-[13px] text-ac-muted">{t("clips.devices.working", { host: view.host })}</p>}
      {view && "synced" in view && (
        <p role="status" className="px-1 text-[13px] text-ac-text">
          {t("clips.devices.synced", { host: view.host, ops: view.synced.opsIn, clipsIn: view.synced.clipsIn, clipsOut: view.synced.clipsOut })}
          {view.synced.refused > 0 && <> {tp("clips.devices.refused", view.synced.refused)}</>}
          {view.synced.missing > 0 && <> {tp("clips.devices.missing", view.synced.missing)}</>}
          {(view.synced.unchecked ?? 0) > 0 && <> {tp("clips.devices.unchecked", view.synced.unchecked!, { host: view.host })}</>}
        </p>
      )}
      {view && "rows" in view && (
        <SettingGroup title={t("clips.devices.shownTitle", { host: view.host })}>
          {view.rows.length === 0 ? (
            <SettingRow title={<span className="text-ac-muted">{t("clips.devices.noClips", { host: view.host })}</span>} />
          ) : (
            view.rows.map((c) => (
              <SettingRow
                key={c.id}
                title={<span className="break-all">{c.preview ?? c.name ?? kindLabel(c.kind)}</span>}
                detail={
                  <span className="flex flex-wrap gap-x-2">
                    <span>{kindLabel(c.kind)}</span>
                    <span>{t("clips.devices.bytes", { bytes: fmtNumber(c.bytes) })}</span>
                    {c.starred && <span>{t("clips.devices.starred")}</span>}
                    {c.collections.map((name) => (
                      <span key={name} className="font-ac-mono">
                        {name}
                      </span>
                    ))}
                  </span>
                }
              />
            ))
          )}
        </SettingGroup>
      )}
    </>
  );
}
