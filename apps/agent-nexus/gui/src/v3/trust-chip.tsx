/**
 * The session header's taint and target (road-to-one-harness-under-every-
 * product 8.2, D9, D12): whether text no owner wrote entered the session, and
 * the worst environment a change in it reached. The CLI computes both
 * (src/order/trust.ts); the shape is declared here because the GUI does not
 * import the CLI's modules.
 */

import { ShieldAlert, ShieldCheck } from "lucide-react";
import { t, type TKey } from "../i18n/index.js";
import { Chip } from "./kit.js";

export type TaintView = "clean" | "tainted" | "suspected";
export type TargetView = "local" | "development" | "staging" | "production" | "unknown";
export interface SessionTrustView {
  taint: TaintView;
  target: TargetView | null;
}

const TAINT: Record<TaintView, TKey> = { clean: "order.trust.taint.clean", tainted: "order.trust.taint.tainted", suspected: "order.trust.taint.suspected" };
const TAINT_LONG: Record<TaintView, TKey> = { clean: "order.trust.taintLong.clean", tainted: "order.trust.taintLong.tainted", suspected: "order.trust.taintLong.suspected" };
const TARGET: Record<TargetView, TKey> = {
  local: "order.trust.target.local",
  development: "order.trust.target.development",
  staging: "order.trust.target.staging",
  production: "order.trust.target.production",
  unknown: "order.trust.target.unknown",
};

export function TrustChip({ trust }: { trust: SessionTrustView }) {
  const risky = trust.taint !== "clean" || trust.target === "production" || trust.target === "unknown";
  const target = trust.target ? t(TARGET[trust.target]) : null;
  return (
    <span role="status" aria-label={t("order.trust.label", { taint: t(TAINT_LONG[trust.taint]), target: target ?? t("order.trust.noTargetLong") })} className="inline-flex shrink-0">
      <Chip kind="status" tone={trust.taint === "suspected" ? "alert" : risky ? "warn" : "ok"} icon={risky ? <ShieldAlert aria-hidden /> : <ShieldCheck aria-hidden />} title={t("order.trust.hint")}>
        {`${t(TAINT[trust.taint])} · ${target ?? t("order.trust.noTarget")}`}
      </Chip>
    </span>
  );
}
