/**
 * The session header's browser (road-to-a-browser-the-agent-enters-by-its-own-
 * door 3.4): which leg the session's browser tool is on, for which account,
 * and how many sites that account's agent browser lists. Only the public leg
 * exists (owner decision BQ2 is open); without a browser tool, no chip.
 */

import { Globe } from "lucide-react";
import { t, tp } from "../i18n/index.js";
import { Chip } from "./kit.js";

export interface SessionBrowserView {
  leg: "public";
  account: string;
  /** The account's agent-seat origin count; null: the account has no agent seat. */
  origins: number | null;
  /** "recorded": calls are checked and recorded; "advisory": the terminal runs it, calls are not checked. Absent: unknown. */
  gate?: "recorded" | "advisory";
}

export function BrowserChip({ browser }: { browser: SessionBrowserView }) {
  const sites = browser.origins === null ? t("agentSeat.header.noSeat") : tp("agentSeat.header.sites", browser.origins);
  const advisory = browser.gate === "advisory";
  const label = t("agentSeat.header.label", { leg: t("agentSeat.header.legLong.public"), account: browser.account, sites });
  const text = t("agentSeat.header.text", { leg: t("agentSeat.header.leg.public"), account: browser.account, sites });
  const hint = browser.gate === "advisory" ? t("agentSeat.header.hint.advisory") : browser.gate === "recorded" ? t("agentSeat.header.hint.recorded") : t("agentSeat.header.hint");
  return (
    <span role="status" aria-label={advisory ? t("agentSeat.header.withGate", { text: label }) : label} className="inline-flex shrink-0">
      <Chip kind="status" tone={advisory ? "warn" : "info"} icon={<Globe aria-hidden />} title={hint}>
        {advisory ? t("agentSeat.header.withGate", { text }) : text}
      </Chip>
    </span>
  );
}
