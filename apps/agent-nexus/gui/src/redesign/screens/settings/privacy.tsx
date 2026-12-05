import { useEffect, useState } from "react";
import { t, tp, type TKey } from "../../../i18n/index.js";
import * as ipc from "../../../ipc.js";
import { Button } from "../../../ui/Button.js";
import { SettingGroup, SettingRow } from "../../../ui/Setting.js";
import { useAS } from "../../../vm/store.js";
import { clearViewCaches } from "../../../vm/view-caches.js";
import { useRun } from "./prefs.js";

/** The manifest's privacy classes, most private first (privacy roadmap, class table). */
const CLASSES: { id: string; key: TKey }[] = [
  { id: "secret", key: "settings.privacy.class.secret" },
  { id: "personal", key: "settings.privacy.class.personal" },
  { id: "project", key: "settings.privacy.class.project" },
  { id: "public", key: "settings.privacy.class.public" },
];

/** "activity 3, hook-events 1": store names stay as the manifest names them. */
function perStore(entries: [string, number][]): string {
  return entries.map(([name, count]) => t("settings.privacy.storeCount", { name, count })).join(", ");
}

/** The window's own cache of what it last read (snapshots, slow cache): cleared
 *  here on demand, and on sign-out (stores roadmap 2.2). */
function CachedViewRow() {
  const s = useAS();
  function clear() {
    const n = clearViewCaches();
    s.toast({ text: n > 0 ? tp("settings.privacy.cacheCleared", n) : t("settings.privacy.cacheEmpty"), tone: "ok" });
  }
  return (
    <SettingRow title={t("settings.privacy.cache")} detail={t("settings.privacy.cacheDetail")}>
      <Button size="sm" onClick={clear}>
        {t("settings.privacy.cacheClear")}
      </Button>
    </SettingRow>
  );
}

/** Settings › General › Stored data (privacy roadmap 4.2): what `privacy status`
 *  reports, as counts and store names — never a store's content or a path. */
export function StoredDataGroup() {
  const s = useAS();
  const run = useRun();
  // null while reading, "failed" when the CLI could not answer: nothing is guessed.
  const [status, setStatus] = useState<ipc.PrivacyStatus | "failed" | null>(null);
  const [busy, setBusy] = useState(false);

  const read = () =>
    ipc
      .privacyStatus()
      .then(setStatus)
      .catch(() => setStatus("failed"));
  useEffect(() => {
    void read();
  }, []);

  async function rearm() {
    setBusy(true);
    const r = await run(() => ipc.privacyRearm());
    if (r)
      s.toast(
        r.working
          ? { text: t("settings.privacy.rearmDone", { replayed: r.replayed, refused: r.refused, superseded: r.superseded }), tone: "ok" }
          : { text: tp("settings.privacy.rearmFailed", r.held), tone: "alert" },
      );
    await read();
    setBusy(false);
  }

  if (status === null || status === "failed") {
    return (
      <SettingGroup title={t("settings.privacy.title")} detail={t("settings.privacy.detail")}>
        <SettingRow title={t("settings.privacy.classes")} detail={status === null ? t("settings.privacy.reading") : t("settings.privacy.notRead")} />
        <CachedViewRow />
      </SettingGroup>
    );
  }

  const known = new Set(CLASSES.map((c) => c.id));
  const classes = [
    ...CLASSES.filter((c) => status.byClass[c.id]).map((c) => t("settings.privacy.classCount", { name: t(c.key), count: status.byClass[c.id]! })),
    // A class the manifest grows later still shows, under its own name.
    ...Object.entries(status.byClass)
      .filter(([id, n]) => !known.has(id) && n > 0)
      .map(([id, n]) => t("settings.privacy.classCount", { name: id, count: n })),
  ].join(" · ");
  const sessionNames = status.sessionText.map((x) => x.name).join(", ");
  const hitTotal = status.hits.reduce((sum, h) => sum + h.count, 0);
  const held = status.quarantine.total;

  return (
    <SettingGroup title={t("settings.privacy.title")} detail={t("settings.privacy.detail")}>
      <SettingRow title={t("settings.privacy.classes")} detail={classes} />
      <SettingRow
        title={t("settings.privacy.sessionText")}
        detail={
          status.sessionText.length
            ? tp("settings.privacy.sessionTextDetail", status.sessionText.length, { names: sessionNames })
            : t("settings.privacy.sessionTextNone")
        }
      />
      <SettingRow
        title={t("settings.privacy.hits")}
        detail={
          hitTotal > 0
            ? tp("settings.privacy.hitsDetail", hitTotal, { stores: perStore(status.hits.filter((h) => h.count > 0).map((h) => [h.store, h.count])) })
            : t("settings.privacy.hitsNone")
        }
      />
      <SettingRow
        title={t("settings.privacy.quarantine")}
        detail={
          held > 0
            ? tp("settings.privacy.quarantineDetail", held, { stores: perStore(Object.entries(status.quarantine.stores).sort((a, b) => a[0].localeCompare(b[0]))) })
            : t("settings.privacy.quarantineNone")
        }
      >
        {held > 0 && (
          <Button size="sm" disabled={busy} onClick={() => void rearm()}>
            {t("settings.privacy.rearm")}
          </Button>
        )}
      </SettingRow>
      <CachedViewRow />
    </SettingGroup>
  );
}
