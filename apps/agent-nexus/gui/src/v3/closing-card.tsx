/**
 * The closing lines as a card (road-to-one-harness-under-every-product 5.8,
 * D16, D18): *unrequested*, *readings* and *altered meaning*, written by code
 * from the order and the diff — or from the reviewer's verdict — and never from
 * the agent's summary. A missing reviewer is said, never drawn as a pass; a
 * `departs` verdict also waits as a Needs-you item (`order` kind).
 *
 * The shape is the CLI's `Closing` (src/order/closing.ts), declared here
 * because the GUI does not import the CLI's modules.
 */

import { ClipboardCheck } from "lucide-react";
import { cn } from "../lib/utils.js";
import { t, type TKey } from "../i18n/index.js";

type NetStatus = "enforced" | "advisory" | "unavailable";

export interface ClosingView {
  textVersion: string;
  source: "verdict" | "code";
  unrequested: string[];
  readings: string[];
  alteredMeaning: { what: string; before: string; after: string }[];
  process: { instruction: "council" | "tests" | "pr"; item: string; state: "met" | "not-met"; count: number }[];
  overall: "matches" | "gaps" | "departs" | null;
  status: { reviewer: NetStatus; unrequested: NetStatus; process: NetStatus };
}

const PROCESS_KEY: Record<ClosingView["process"][number]["instruction"], TKey> = {
  council: "order.process.council",
  tests: "order.process.tests",
  pr: "order.process.pr",
};
const OVERALL_KEY: Record<NonNullable<ClosingView["overall"]>, TKey> = {
  matches: "order.closing.overall.matches",
  gaps: "order.closing.overall.gaps",
  departs: "order.closing.overall.departs",
};
const REVIEWER_KEY: Record<NetStatus, TKey> = {
  enforced: "order.closing.reviewer.enforced",
  advisory: "order.closing.reviewer.advisory",
  unavailable: "order.closing.reviewer.unavailable",
};

export function ClosingCard({ closing: c }: { closing: ClosingView }) {
  const notMet = c.process.filter((p) => p.state === "not-met");
  const title = t("order.closing.title");
  return (
    <section aria-label={title} data-text-version={c.textVersion} className={cn("rounded-[10px] border bg-ac-panel px-3.5 py-2.5 text-[12.5px] text-ac-soft", c.overall === "departs" ? "border-ac-alert" : "border-ac-line")}>
      <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ac-text [&_svg]:size-3.5">
        <ClipboardCheck aria-hidden />
        {title}
      </div>
      <ul className="space-y-1">
        <li>
          {c.status.unrequested === "unavailable" ? (
            t("order.closing.unrequestedUnavailable")
          ) : (
            <>
              <span className="text-ac-text">{t("order.closing.unrequested")}: </span>
              {c.unrequested.length ? <span className="font-ac-mono text-[11.5px]">{c.unrequested.join(", ")}</span> : t("order.closing.unrequestedNone")}
            </>
          )}
        </li>
        {c.readings.length > 0 && (
          <li>
            <span className="text-ac-text">{t("order.closing.readings")}: </span>
            {c.readings.join("; ")}
          </li>
        )}
        {c.alteredMeaning.map((a, i) => (
          <li key={`a${i}`}>
            <span className="text-ac-text">{t("order.closing.altered")}: </span>
            {t("order.closing.alteredLine", { what: a.what, before: a.before, after: a.after })}
          </li>
        ))}
        {notMet.map((p) => (
          <li key={p.instruction} className="text-ac-warn-text">
            {t("order.closing.notMet", { what: t(PROCESS_KEY[p.instruction]), count: p.count })}
          </li>
        ))}
        {c.overall && <li className={cn(c.overall === "departs" ? "text-ac-alert-text" : c.overall === "gaps" ? "text-ac-warn-text" : "text-ac-ok-text")}>{t(OVERALL_KEY[c.overall])}</li>}
        <li className={cn(c.status.reviewer === "unavailable" && "text-ac-muted")}>{t(REVIEWER_KEY[c.status.reviewer])}</li>
      </ul>
      <div className="mt-1.5 text-[11px] text-ac-faint">{t("order.closing.byCode")}</div>
    </section>
  );
}
