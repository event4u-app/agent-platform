/**
 * The terminal view of a session in the user's own terminal: the same
 * transcript the chat view reads, drawn the way the CLI draws it (prompt,
 * `●` tool lines, `⎿` results) on the terminal's colours. Read-only — the
 * user types in their own terminal. Nothing here is a real PTY.
 */
import { useEffect, useMemo, useRef } from "react";
import { conversationNotice } from "./conversation-notice.js";
import { fold, type AsEvent, type ChatRow } from "./timeline.js";
import { t, tp } from "../i18n/index.js";
import { tx } from "../i18n/react.js";

const ansi = (n: number) => ({ color: `var(--as-ansi-${n})` });
const DIM = ansi(8);

function Row({ r }: { r: ChatRow }) {
  switch (r.k) {
    case "user":
      return (
        <div className="whitespace-pre-wrap">
          <span style={DIM}>{"> "}</span>
          {r.text}
          {r.images > 0 && <span style={DIM}>{` ${tp("transcript.term.images", r.images)}`}</span>}
        </div>
      );
    case "assistant":
      return <div className="whitespace-pre-wrap">{r.text}</div>;
    case "tool": {
      const dot = r.state === "failed" ? ansi(1) : r.state === "running" ? ansi(3) : ansi(2);
      return (
        <div>
          <div className="whitespace-pre-wrap">
            <span style={dot}>● </span>
            <span className="font-semibold">{r.name}</span>
            <span style={DIM}>({r.summary})</span>
          </div>
          {r.diffs.map((d) => (
            <div key={d.path} className="whitespace-pre-wrap" style={DIM}>
              {"  ⎿  "}
              {tx("transcript.term.updated", { path: d.path, added: <span style={ansi(2)}>+{d.added}</span>, removed: <span style={ansi(1)}>−{d.removed}</span> })}
            </div>
          ))}
          {r.result && (
            <div className="whitespace-pre-wrap" style={DIM}>
              {"  ⎿  "}
              {r.result}
            </div>
          )}
        </div>
      );
    }
    case "subagent":
      return (
        <div className="whitespace-pre-wrap">
          <span style={r.state === "failed" ? ansi(1) : r.state === "running" ? ansi(3) : ansi(6)}>● </span>
          <span className="font-semibold">{t("transcript.term.task")}</span>
          <span style={DIM}>
            ({r.type} · {r.description})
          </span>
        </div>
      );
    case "approval":
      return (
        <div className="whitespace-pre-wrap" style={ansi(3)}>
          {"  ⏵ "}{t("transcript.term.wants", { tool: r.tool, summary: r.summary })}
          {r.resolved && <span style={DIM}>{` — ${r.resolved === "allow" ? t("transcript.term.allowed") : t("transcript.term.denied")}`}</span>}
        </div>
      );
    case "question":
      return (
        <div className="whitespace-pre-wrap" style={ansi(3)}>
          {r.questions.map((q) => `  ? ${q.question}`).join("\n")}
        </div>
      );
    case "plan":
      return (
        <div className="whitespace-pre-wrap">
          <span style={ansi(5)}>{t("transcript.term.plan")} </span>
          {r.text}
        </div>
      );
    case "error":
      return (
        <div className="whitespace-pre-wrap" style={ansi(1)}>
          {r.message}
        </div>
      );
    case "notice":
      return (
        <div className="whitespace-pre-wrap" style={DIM}>
          {`  ✻ ${conversationNotice(r.kind, r.kind === "cleared" ? r.carry : undefined)?.text ?? r.text}`}
        </div>
      );
  }
}

export function TranscriptTerminal({ events }: { events: readonly AsEvent[] }) {
  const rows = useMemo(() => fold(events).rows, [events]);
  const end = useRef<HTMLDivElement>(null);
  // Like a terminal: the newest output is in view.
  useEffect(() => end.current?.scrollIntoView?.({ block: "end" }), [rows.length]);
  return (
    <div
      data-terminal-transcript
      aria-label={t("transcript.term.aria")}
      className="min-h-0 flex-1 space-y-[0.75em] overflow-y-auto px-5 py-4 font-ac-mono text-[12.5px] leading-[1.5]"
      style={{ background: "var(--as-term-bg)", color: "var(--as-term-fg)" }}
    >
      {rows.length === 0 ? <div style={DIM}>{t("transcript.term.empty")}</div> : rows.map((r) => <Row key={`${r.k}:${r.id}`} r={r} />)}
      <div ref={end} />
    </div>
  );
}
