/** Settings › Clips: the clip history's switch, retention, ignore list and size limits (docs/contracts/clips.md). */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { fmtNumber, t, useLang } from "../i18n/index.js";
import * as ipc from "../ipc.js";
import type { ClipSettingKey, ClipSettings, ClipSettingsResult } from "../ipc.js";
import { Button } from "../ui/Button.js";
import { SettingGroup, SettingRow } from "../ui/Setting.js";
import { Switch } from "../ui/Switch.js";
import { ClipDevices } from "./settings-clip-devices.js";

const MB = 1024 * 1024;
/** The ceilings a limit can only be lowered from (clips contract: text 1 MB, a file 20 MB). */
const CEILING_MB = { text: 1, file: 20 };

const INPUT = "h-8 rounded-md border border-ac-line2 bg-ac-raise px-2 text-[13px] text-ac-text";

/** The CLI's validation texts (src/clips/settings.ts, src/commands/clip.ts) by what they are about; the JSON carries no stable code. */
const KNOWN_ERRORS: Array<[RegExp, "clips.err.retention" | "clips.err.limit" | "clips.err.bundle" | "clips.err.unknownKey" | "clips.err.on"]> = [
  [/^unknown setting/, "clips.err.unknownKey"],
  [/^retentionDays /, "clips.err.retention"],
  [/^limits\.(textBytes|fileBytes) /, "clips.err.limit"],
  [/^ignoreApps /, "clips.err.bundle"],
  [/^on must /, "clips.err.on"],
];

/** The translated reasons for a CLI refusal, or null when any part of it is not a known validation. */
function translateRefusal(raw: string): string | null {
  const parts = raw.startsWith("unknown setting") ? [raw] : raw.split("; ");
  const keys = parts.map((p) => KNOWN_ERRORS.find(([re]) => re.test(p))?.[1]);
  if (keys.some((k) => !k)) return null;
  return [...new Set(keys as string[])].map((k) => t(k as Parameters<typeof t>[0])).join(" ");
}

const mbText = (bytes: number) => String(Math.round((bytes / MB) * 1000) / 1000);

export function ClipsSettings({ read = ipc.clipSettings, write = ipc.setClipSetting, devices = true }: { read?: () => Promise<ClipSettings>; write?: (key: ClipSettingKey, value: string) => Promise<ClipSettingsResult>; devices?: boolean }) {
  useLang();
  const [s, setS] = useState<ClipSettings | null>(null);
  const [error, setError] = useState<ReactNode | null>(null);
  const [lacking, setLacking] = useState(false);
  const [days, setDays] = useState("");
  const [textMb, setTextMb] = useState("");
  const [fileMb, setFileMb] = useState("");
  const [app, setApp] = useState("");

  const confirmed = useRef<ClipSettings | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef(0);
  const inFlight = useRef(0);

  const take = (next: ClipSettings) => {
    confirmed.current = next;
    setS(next);
    setDays(String(next.retentionDays));
    setTextMb(mbText(next.limits.textBytes));
    setFileMb(mbText(next.limits.fileBytes));
  };

  useEffect(() => {
    let live = true;
    // Another reader is another CLI: nothing read or refused before stands for it.
    confirmed.current = null;
    setS(null);
    setError(null);
    setLacking(false);
    read().then(
      (v) => live && take(v),
      (e: unknown) => live && (e instanceof ipc.CliLacksCommand ? setLacking(true) : setError(t("clips.readFailed", { error: e instanceof Error ? e.message : String(e) }))),
    );
    return () => {
      live = false;
    };
  }, [read]);

  const refusal = (raw: string): ReactNode => {
    const reason = translateRefusal(raw);
    if (!reason) return t("clips.saveFailed", { error: raw });
    return (
      <>
        {t("clips.saveFailed", { error: reason })} <span className="text-ac-muted">{t("clips.cliSaid", { text: raw })}</span>
      </>
    );
  };

  /** One write in flight; each queued write is built from the last confirmed settings when its turn comes, and only the newest request's answer reaches the screen. */
  const save = (key: ClipSettingKey, build: (current: ClipSettings) => string | null): Promise<boolean> => {
    const mine = ++latest.current;
    const run = async (): Promise<boolean> => {
      const base = confirmed.current ?? s;
      const value = base ? build(base) : null;
      if (value === null) return true;
      let message: ReactNode = null;
      try {
        const r = await write(key, value);
        if (r.ok) {
          confirmed.current = r.settings;
          if (mine === latest.current) {
            setError(null);
            take(r.settings);
          }
          return true;
        }
        message = refusal(r.error);
      } catch (e) {
        message = t("clips.saveFailed", { error: e instanceof Error ? e.message : String(e) });
      }
      if (mine === latest.current) {
        setError(message);
        if (confirmed.current) take(confirmed.current);
      }
      return false;
    };
    const result = inFlight.current === 0 ? run() : queue.current.then(run, run);
    inFlight.current++;
    queue.current = result.finally(() => {
      inFlight.current--;
    });
    return result;
  };

  if (!s && lacking) return <p className="text-[13px] text-ac-muted">{t("clips.lacking")}</p>;
  if (!s) return error ? <p role="alert" className="text-[13px] text-ac-alert-text">{error}</p> : <p className="text-[13px] text-ac-muted">{t("clips.loading")}</p>;

  const commit = (key: ClipSettingKey, draft: string, current: string, toValue: (d: string) => string = (d) => d.trim()) => {
    if (draft.trim() === current) return;
    void save(key, () => toValue(draft));
  };
  const onEnter = (run: () => void) => (e: React.KeyboardEvent) => {
    if (e.key === "Enter") run();
  };
  const addApp = () => {
    const id = app.trim();
    if (!id) return;
    void save("ignoreApps", (cur) => (cur.ignoreApps.includes(id) ? null : [...cur.ignoreApps, id].join(","))).then((okay) => okay && setApp(""));
  };
  const bytes = (d: string) => String(Math.round(Number(d) * MB));

  return (
    <>
      {error && <p role="alert" className="text-[13px] text-ac-alert-text">{error}</p>}
      <SettingGroup>
        <SettingRow title={t("clips.keep")} detail={t("clips.keepHint")}>
          <Switch checked={s.on} onChange={(v) => void save("on", () => String(v))} label={t("clips.keep")} />
        </SettingRow>
        <SettingRow title={t("clips.retention")} detail={t("clips.retentionHint")}>
          <input
            type="number"
            min={1}
            step={1}
            aria-label={t("clips.retention")}
            className={`${INPUT} w-24`}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            onBlur={() => commit("retentionDays", days, String(s.retentionDays))}
            onKeyDown={onEnter(() => commit("retentionDays", days, String(s.retentionDays)))}
          />
        </SettingRow>
      </SettingGroup>
      <SettingGroup title={t("clips.ignoreTitle")} detail={t("clips.ignoreHint")}>
        {s.ignoreApps.length === 0 ? (
          <SettingRow title={<span className="text-ac-muted">{t("clips.ignoreEmpty")}</span>} />
        ) : (
          s.ignoreApps.map((id) => (
            <SettingRow key={id} title={<span className="font-ac-mono text-[12px]">{id}</span>}>
              <Button variant="ghost" size="sm" aria-label={t("clips.remove", { app: id })} onClick={() => void save("ignoreApps", (cur) => cur.ignoreApps.filter((x) => x !== id).join(","))}>
                <X />
              </Button>
            </SettingRow>
          ))
        )}
        <SettingRow title={null}>
          <input aria-label={t("clips.ignoreInput")} placeholder={t("clips.ignorePlaceholder")} className={`${INPUT} w-64 font-ac-mono`} value={app} onChange={(e) => setApp(e.target.value)} onKeyDown={onEnter(addApp)} />
          <Button size="sm" onClick={addApp}>{t("clips.add")}</Button>
        </SettingRow>
      </SettingGroup>
      <SettingGroup title={t("clips.limitsTitle")} detail={t("clips.limitsHint", { text: fmtNumber(CEILING_MB.text), file: fmtNumber(CEILING_MB.file) })}>
        <SettingRow title={t("clips.limitText")}>
          <input type="number" min={0.001} max={CEILING_MB.text} step={0.001} aria-label={t("clips.limitText")} className={`${INPUT} w-24`} value={textMb} onChange={(e) => setTextMb(e.target.value)} onBlur={() => commit("limits.textBytes", textMb, mbText(s.limits.textBytes), bytes)} onKeyDown={onEnter(() => commit("limits.textBytes", textMb, mbText(s.limits.textBytes), bytes))} />
        </SettingRow>
        <SettingRow title={t("clips.limitFile")}>
          <input type="number" min={0.001} max={CEILING_MB.file} step={0.001} aria-label={t("clips.limitFile")} className={`${INPUT} w-24`} value={fileMb} onChange={(e) => setFileMb(e.target.value)} onBlur={() => commit("limits.fileBytes", fileMb, mbText(s.limits.fileBytes), bytes)} onKeyDown={onEnter(() => commit("limits.fileBytes", fileMb, mbText(s.limits.fileBytes), bytes))} />
        </SettingRow>
      </SettingGroup>
      <p className="px-1 text-xs text-ac-muted">{t("clips.honestLimit")}</p>
      {devices && <ClipDevices />}
    </>
  );
}
