import { afterEach, describe, expect, it } from "vitest";
import { setLangForTests } from "../../i18n/index.js";
import { usageFailureNotice } from "../../vm/usage-loader.js";
import { localizeNoticeText, localizeNotification, noticeEn } from "./notice-text.js";

afterEach(() => setLangForTests("en"));

describe("notice text", () => {
  it("writes the canonical English whatever the live language", () => {
    setLangForTests("de");
    expect(noticeEn("engines.notice.switchedBody", { tool: "Claude", name: "work" })).toBe("Claude is now using work.");
  });

  it("leaves English untouched", () => {
    expect(localizeNoticeText("Updated to v1.2.3")).toBe("Updated to v1.2.3");
  });

  it("translates what the GUI logged, keeping the logged values", () => {
    setLangForTests("de");
    expect(localizeNoticeText(noticeEn("engines.notice.updatedTitle", { tag: "v1.2.3" }))).toBe("Auf v1.2.3 aktualisiert");
    const msg = noticeEn("engines.notice.limitNearRebind", { tool: "claude", account: "work", threshold: "90", target: "home" });
    expect(localizeNoticeText(msg)).toBe(
      "claude/work hat ≥90\u00a0% erreicht – Vorschlag: claude/home. Wechsle mit `agent-switch rebind` (kein automatischer Wechsel).",
    );
    const hl = noticeEn("engines.notice.agentConfigBodyHighlight", { current: "1.0", latest: "1.1", highlight: "Faster sync" });
    expect(localizeNoticeText(hl)).toBe("v1.0 → v1.1 – Faster sync · Neuigkeiten unter Tools → agent-config.");
    expect(localizeNoticeText(noticeEn("engines.notice.agentConfigTitle"))).toBe("agent-config-Update verfügbar");
    expect(localizeNoticeText(noticeEn("engines.notice.toolUpdateTitle", { tool: "rtk" }))).toBe("rtk: Update verfügbar");
  });

  it("shows text it does not know as logged", () => {
    setLangForTests("de");
    expect(localizeNotification({ title: "Claude finished", message: "work finished its turn." })).toEqual({
      title: "Claude finished",
      message: "work finished its turn.",
    });
  });
});

describe("usage read failure notices", () => {
  const NOW = Date.parse("2026-12-09T10:00:00Z");
  const hhmm = (ms: number) => {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };
  const read = (outcome: string, notBefore: string | null = null) => ({ outcome: outcome as never, at: "2026-12-09T10:00:00.000Z", notBefore });
  const text = (r: ReturnType<typeof read> | null) => {
    const f = usageFailureNotice(r, "claude/work", NOW);
    return noticeEn(f.key, f.params);
  };

  it("names a sign-in, a throttle with its next try, and offline; the rest keep the generic body", () => {
    expect(text(read("sign-in-needed"))).toBe("Sign in again to read usage for claude/work.");
    const next = NOW + 40 * 60_000;
    expect(text(read("throttled", new Date(next).toISOString()))).toBe(`The provider is throttling usage reads for claude/work. Next try ${hhmm(next)}.`);
    expect(text(read("offline"))).toBe("Offline — usage for claude/work could not be read.");
    for (const r of [null, read("ok"), read("refused"), read("provider-error"), read("unreadable"), read("throttled"), read("throttled", new Date(NOW - 1000).toISOString())]) {
      expect(text(r)).toBe("Could not fetch usage limits for claude/work.");
    }
  });

  it("shows the same text in German, with the logged values kept", () => {
    setLangForTests("de");
    const next = NOW + 40 * 60_000;
    const de = (r: ReturnType<typeof read>) => {
      const f = usageFailureNotice(r, "claude/work", NOW);
      return localizeNoticeText(noticeEn(f.key, f.params));
    };
    expect(de(read("sign-in-needed"))).toBe("Melde dich erneut an, damit die Nutzung für claude/work gelesen werden kann.");
    expect(de(read("throttled", new Date(next).toISOString()))).toBe(`Der Anbieter bremst Nutzungsabfragen für claude/work. Nächster Versuch ${hhmm(next)}.`);
    expect(de(read("offline"))).toBe("Offline – die Nutzung für claude/work ließ sich nicht lesen.");
  });

  it("translates the reason the daemon appends to its outage notice", () => {
    setLangForTests("de");
    const msg = "Could not fetch usage limits for claude/work for 15 min (sign in again). Keeping the last known values.";
    expect(localizeNoticeText(msg)).toBe("Die Nutzungslimits für claude/work ließen sich seit 15 Min. nicht abrufen (erneut anmelden). Die letzten bekannten Werte bleiben stehen.");
    expect(localizeNoticeText("Could not fetch usage limits for claude/work for 15 min (the provider is throttling usage reads). Keeping the last known values.")).toBe(
      "Die Nutzungslimits für claude/work ließen sich seit 15 Min. nicht abrufen (der Anbieter bremst Nutzungsabfragen). Die letzten bekannten Werte bleiben stehen.",
    );
  });
});
