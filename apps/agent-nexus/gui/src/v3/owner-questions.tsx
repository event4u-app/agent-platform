/**
 * Owner questions in the Needs-you tab (road-to-a-memory-that-travels-with-its-owner 3.4): the open entries of
 * each repository's agents/owner-questions.md, listed after the approvals. A separate section: never a badge,
 * never part of the needs count, no notification, no dismiss. The titles are another party's text: plain text only,
 * held in memory, and only a path and an id ever leave this component.
 */

import { CircleHelp } from "lucide-react";
import { t } from "../i18n/index.js";
import type { OwnerQuestionRepo, OwnerQuestions } from "../ipc.js";
import { Act } from "./kit.js";

type Tree = { path: string; branch: string | null; nth?: number };
type OnOpen = (tree: string, id: string, nth?: number) => void;
const branchName = (b: string | null) => b ?? t("ownerQuestions.detached");

function Neutral({ text }: { text: string }) {
  return <p className="px-2 py-1 text-[12px] text-ac-soft">{text}</p>;
}

function Row({ repo, q, onOpen }: { repo: OwnerQuestionRepo; q: OwnerQuestionRepo["questions"][number]; onOpen: OnOpen }) {
  const branches = q.trees.map((w) => branchName(w.branch)).join(", ");
  const open = (w: Tree) => (
    <Act key={w.path} kind="secondary" onClick={() => (w.nth !== undefined ? onOpen(w.path, q.id, w.nth) : onOpen(w.path, q.id))}>
      <span aria-label={t("ownerQuestions.openIn", { id: q.id, branch: branchName(w.branch) })}>{q.trees.length > 1 ? branchName(w.branch) : t("ownerQuestions.open")}</span>
    </Act>
  );
  return (
    <div className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-ac-raise" data-owner-question={q.id}>
      <CircleHelp aria-hidden className="size-3.5 shrink-0 text-ac-soft" />
      <span className="font-ac-mono text-[11px] text-ac-soft">{q.id}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] text-ac-text">{q.title}</span>
        <span className="block truncate text-[11px] text-ac-soft">{`${repo.name} · ${branches}`}</span>
      </span>
      <span className="flex shrink-0 items-center gap-1">{q.trees.map(open)}</span>
    </div>
  );
}

export function OwnerQuestionsSection({ report, onOpen }: { report: OwnerQuestions | null | undefined; onOpen: OnOpen }) {
  if (!report || report.repos.length === 0) return null;
  const rows = report.repos.flatMap((r) => [
    ...(r.error ? [<Neutral key={`e:${r.repo}`} text={t("ownerQuestions.repoError", { repo: r.name })} />] : []),
    ...r.unreadable.map((u) => <Neutral key={`u:${u.path}`} text={t("ownerQuestions.unreadable", { repo: r.name, branch: branchName(u.branch) })} />),
    ...r.questions.map((q) => <Row key={`q:${r.repo}:${q.id}:${q.title}`} repo={r} q={q} onOpen={onOpen} />),
  ]);
  if (rows.length === 0) return null;
  return (
    <section data-owner-questions="" aria-label={t("ownerQuestions.title")} className="pt-2">
      <div className="flex h-8 items-center gap-2 px-3.5">
        <span className="text-[11px] font-semibold text-ac-soft">{t("ownerQuestions.title")}</span>
        <span className="text-[11px] text-ac-soft">{report.count}</span>
      </div>
      <div className="px-2.5">{rows}</div>
    </section>
  );
}
