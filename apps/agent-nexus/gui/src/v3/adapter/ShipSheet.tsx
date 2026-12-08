/** The one Ship sheet (road-to-a-tree-of-its-own-and-one-step-to-ship 3.5, ADR-012 decision 7): what the
 *  commit takes, where the push goes and the PR, with the message prefilled from the session title and a
 *  "Suggest" that asks the session's own agent (one turn on its account, said before it runs). What it
 *  last showed is kept in `state`, which the confirm sends back, so the CLI can refuse when anything
 *  changed since. */
import { useRef, useState } from "react";

import type { ShipFloorCode, ShipLaterJson, ShipPlanJson, ShipStage, ShipTargetClass } from "../../ipc.js";
import { t, tp, type TKey } from "../../i18n/index.js";
import { Button } from "../../ui/Button.js";
import { TextInput } from "../../ui/TextInput.js";
import { SuggestError, type ShipSuggestion } from "./ship-suggest.js";

export interface ShipSheetState {
  plan: ShipPlanJson;
  message: string;
  title: string;
  body: string;
  /** The owner ticked that they looked at what changes later in production (needed when `plan.effects` is set). */
  acknowledged: boolean;
}

/** Where Suggest sends its one turn; null when the app cannot type into the session. */
export type ShipSuggest = { account: string; run: () => Promise<ShipSuggestion> } | null;

const STAGE: Record<ShipStage, TKey> = { done: "ship.stage.done", "not done": "ship.stage.not done", unknown: "ship.stage.unknown", skipped: "ship.stage.skipped" };
const WHY: Record<NonNullable<ShipPlanJson["shared"]>, TKey> = { checkout: "ship.why.checkout", "started-elsewhere": "ship.why.started-elsewhere", others: "ship.why.others" };
const LATER: Record<ShipLaterJson["kind"], TKey> = { migration: "ship.later.kind.migration", infra: "ship.later.kind.infra", "deploy-tag": "ship.later.kind.deploy-tag", unreadable: "ship.later.kind.unreadable" };
const FLOOR: Record<ShipFloorCode, TKey> = {
  none: "ship.floor.other",
  run: "ship.floor.other",
  unknown: "ship.floor.unknown",
  production: "ship.floor.production",
  protected: "ship.floor.protected",
  reserved: "ship.floor.reserved",
  unclassified: "ship.floor.unclassified",
  other: "ship.floor.other",
};
const TARGET: Record<ShipTargetClass, TKey> = { local: "ship.target.local", development: "ship.target.development", staging: "ship.target.staging", production: "ship.target.production", unknown: "ship.target.unknown" };
const SHOWN = 8;
export const shipTodo = (s: ShipStage) => s === "not done" || s === "unknown";
export const firstLine = (s: string) => s.trim().split("\n")[0] ?? "";

/** Where the push goes: the ref, the URL and the declared target; or that the remote already has it. Shared with the set sheet. */
export function ShipPushLine({ plan: p }: { plan: ShipPlanJson }) {
  return shipTodo(p.stages.push) ? (
    <p className="[text-wrap:pretty]">
      {t("ship.push", { branch: p.rename?.to ?? p.branch ?? "", remote: p.remote })} <span className="font-ac-mono text-ac-text">{p.ref}</span>
      {p.pushUrl && <span className="font-ac-mono text-ac-muted"> ({p.pushUrl})</span>}
      {p.floor.target && (
        <span className="block text-xs text-ac-muted">{t("ship.target", { host: p.floor.target.host ?? t("ship.target.here"), where: t(TARGET[p.floor.target.class] ?? "ship.target.unknown") })}</span>
      )}
    </p>
  ) : (
    <p>{t("ship.pushed", { remote: p.remote })}</p>
  );
}

/** What the owner acknowledges: the floor's verdict and each later item with its file, the CLI's reason and the statements. */
export function ShipLaterDetails({ plan: p }: { plan: ShipPlanJson }) {
  return (
    <>
      {p.floor.verdict !== "run" && <p>{t(FLOOR[p.floor.code] ?? "ship.floor.other", { host: p.floor.target?.host ?? t("ship.target.here") })}</p>}
      <ul className="flex flex-col gap-1.5">
        {p.later.map((e, i) => (
          <li key={i} className="flex flex-col gap-0.5">
            <span>
              {t(LATER[e.kind])}
              {e.file && <span className="font-ac-mono text-xs text-ac-muted"> {e.file}</span>}
            </span>
            {e.reason && <span className="text-xs text-ac-muted">{e.reason}</span>}
            {e.show.map((l, j) => (
              <code key={j} className="block whitespace-pre-wrap break-all font-ac-mono text-xs text-ac-text">
                {l}
              </code>
            ))}
          </li>
        ))}
      </ul>
    </>
  );
}

export function ShipSheet({ initial, state, suggest }: { initial: ShipPlanJson; state: ShipSheetState; suggest: ShipSuggest }) {
  const p = initial;
  const [message, setMessage] = useState(state.message);
  const [title, setTitle] = useState(state.title);
  const [body, setBody] = useState(state.body);
  const [ask, setAsk] = useState<"idle" | "confirm" | "waiting">("idle");
  const [suggestError, setSuggestError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(state.acknowledged);
  const titleEdited = useRef(false);
  const commit = shipTodo(p.stages.commit);
  const prLeft = shipTodo(p.stages.pr);
  const n = p.files.length;

  const editMessage = (v: string) => {
    setMessage(v);
    state.message = v;
    // With no commit ahead yet the PR title is the message's first line, until it is edited.
    if (!titleEdited.current && !p.title) {
      setTitle(firstLine(v));
      state.title = firstLine(v);
    }
  };
  const runSuggest = () => {
    if (!suggest) return;
    setAsk("waiting");
    setSuggestError(null);
    suggest.run().then(
      (s) => {
        if (commit) editMessage(s.message);
        titleEdited.current = true;
        setTitle(s.title);
        state.title = s.title;
        setBody(s.body);
        state.body = s.body;
        setAsk("idle");
      },
      (e: unknown) => {
        const reason = e instanceof SuggestError ? t(e.code === "timeout" ? "ship.suggestTimeout" : "ship.suggestUnread") : e instanceof Error ? e.message : String(e);
        setSuggestError(t("ship.suggestFailed", { reason }));
        setAsk("idle");
      },
    );
  };

  return (
    <div className="flex flex-col gap-3 text-[13px] text-ac-soft">
      {commit ? (
        <div className="flex flex-col gap-1.5">
          <p>{p.owned ? tp("ship.every", n) : tp("ship.staged", n)}</p>
          {!p.owned && p.shared && <p className="text-xs text-ac-muted">{t(WHY[p.shared], { names: p.others.join(", ") })}</p>}
          <ul className="font-ac-mono text-xs text-ac-text">
            {p.files.slice(0, SHOWN).map((f) => (
              <li key={f.path}>
                {f.status} {f.path}
              </li>
            ))}
            {n > SHOWN && <li className="font-sans text-ac-muted">{tp("ship.more", n - SHOWN)}</li>}
          </ul>
          {p.left > 0 && <p className="text-xs text-ac-muted">{tp("ship.left", p.left)}</p>}
          <label className="flex flex-col gap-1">
            <span className="text-xs text-ac-muted">{t("ship.message")}</span>
            <textarea
              aria-label={t("ship.message")}
              className="min-h-[56px] w-full rounded-md border border-ac-line2 bg-ac-panel px-2 py-1.5 text-[13px] text-ac-text outline-none"
              value={message}
              onChange={(e) => editMessage(e.target.value)}
            />
          </label>
          {!message.trim() && <p className="text-xs text-ac-warn-text">{t("ship.messageNeeded")}</p>}
        </div>
      ) : (
        <p>{t("ship.nothingToCommit")}</p>
      )}
      {p.rename && <p>{t("ship.rename", { name: p.rename.to })}</p>}
      <ShipPushLine plan={p} />
      {p.existing ? (
        <p>{t("ship.prOpen", { number: p.existing.number })}</p>
      ) : (
        prLeft && (
          <div className="flex flex-col gap-1.5">
            <p>{t("ship.pr", { repo: p.repo ?? "", base: p.base ?? "" })}</p>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ac-muted">{t("ship.prTitle")}</span>
              <TextInput
                aria-label={t("ship.prTitle")}
                className="w-full text-[13px]"
                value={title}
                maxLength={200}
                onChange={(e) => {
                  titleEdited.current = true;
                  setTitle(e.target.value);
                  state.title = e.target.value;
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs text-ac-muted">{t("ship.prBody")}</span>
              <textarea
                aria-label={t("ship.prBody")}
                placeholder={t("ship.prBodyFill")}
                className="min-h-[56px] w-full rounded-md border border-ac-line2 bg-ac-panel px-2 py-1.5 text-[13px] text-ac-text outline-none"
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  state.body = e.target.value;
                }}
              />
            </label>
          </div>
        )
      )}
      {(commit || prLeft) && (
        <div className="flex flex-col gap-1.5 rounded-md border border-ac-line bg-ac-bg px-2.5 py-2 text-xs">
          {!suggest ? (
            <p className="text-ac-muted">{t("ship.suggestNone")}</p>
          ) : ask === "confirm" ? (
            <>
              <p>{t("ship.suggestCost", { account: suggest.account })}</p>
              <span className="flex gap-2">
                <Button size="sm" variant="primary" onClick={runSuggest}>
                  {t("ship.suggestSend")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setAsk("idle")}>
                  {t("ship.suggestCancel")}
                </Button>
              </span>
            </>
          ) : ask === "waiting" ? (
            <p role="status">{t("ship.suggestWaiting")}</p>
          ) : (
            <span className="flex items-center gap-2">
              <Button size="sm" onClick={() => setAsk("confirm")}>
                {t("ship.suggest")}
              </Button>
              <span className="text-ac-muted">{t("ship.suggestCost", { account: suggest.account })}</span>
            </span>
          )}
          {suggestError && (
            <p role="alert" className="text-ac-alert-text">
              {suggestError}
            </p>
          )}
        </div>
      )}
      {p.effects && (
        <div className="flex flex-col gap-1.5 rounded-md border border-ac-line2 bg-ac-bg px-2.5 py-2">
          <p className="font-medium text-ac-warn-text">{t("ship.later.title")}</p>
          <ShipLaterDetails plan={p} />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={t("ship.later.ack")}
              checked={acknowledged}
              onChange={(e) => {
                setAcknowledged(e.target.checked);
                state.acknowledged = e.target.checked;
              }}
            />
            <span>{t("ship.later.ack")}</span>
          </label>
        </div>
      )}
      <p className="text-xs text-ac-muted">{t("ship.stages", { commit: t(STAGE[p.stages.commit]), push: t(STAGE[p.stages.push]), pr: t(STAGE[p.stages.pr]) })}</p>
      {p.problem && (
        <p role="alert" className="text-ac-alert-text">
          {p.problem.message} — {p.problem.fix}
        </p>
      )}
    </div>
  );
}
