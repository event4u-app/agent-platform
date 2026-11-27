import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChildrenWindow, SummaryWindow, changedFiles, type SummaryFacts } from "./panels.js";
import { ChangesWindow } from "./changes.js";
import { rightItems } from "./frame.js";

afterEach(cleanup);
const facts = (over: Partial<SummaryFacts> = {}): SummaryFacts => ({
  next: { text: "CI fails on e2e; send it to the agent.", action: "Send to agent" },
  pr: { number: 311, url: "https://github.com/o/r/pull/311", ci: "FAILURE", lifecycle: "OPEN", mergeable: "CONFLICTING", review: "REVIEW_REQUIRED", failingChecks: ["e2e (chromium)"] },
  git: { branch: "feat/checkout", worktree: true, changed: 3, ahead: 1, behind: 0 },
  limit: null,
  more: { id: "7f3c…", host: "tmux · as-501", library: "pinned · in vault", children: "1 subagent" },
  ...over,
});
const sum = (f: SummaryFacts, extra: object = {}) => <SummaryWindow f={f} onNext={vi.fn()} onCreatePr={vi.fn()} onOpenPr={vi.fn()} onHide={vi.fn()} moreOpen={false} onToggleMore={vi.fn()} {...extra} />;

describe("right tool windows (spec §9)", () => {
  it("Summary: next step with one action, the PR's axes and failing checks, git in one line, provenance in the tooltip", () => {
    const onNext = vi.fn();
    render(sum(facts(), { onNext }));
    fireEvent.click(screen.getByText("Send to agent"));
    expect(onNext).toHaveBeenCalledOnce();
    expect(screen.getByText("CI failing")).toBeTruthy();
    expect(screen.getByText("open · conflict · review required")).toBeTruthy();
    expect(screen.getByText("e2e (chromium) failed")).toBeTruthy();
    expect(screen.getByText("3 changed")).toBeTruthy();
    expect(screen.getByText("3 changed").parentElement!.textContent).toBe("3 changed · ↑1 ↓0");
    expect(screen.getByText("Pull request").getAttribute("title")).toBe("GitHub · refreshed every 60 s while the session runs");
  });

  it("Summary without a PR offers Create PR; no next step, no box", () => {
    const onCreatePr = vi.fn();
    render(sum(facts({ pr: null, next: null }), { onCreatePr }));
    expect(screen.queryByText("Send to agent")).toBeNull();
    fireEvent.click(screen.getByText("Create PR…"));
    expect(onCreatePr).toHaveBeenCalledOnce();
  });

  it("Changes names commits without a PR and creates one there (owner, 2026-11-27); none: no line", () => {
    const onCreatePr = vi.fn();
    const { unmount } = render(<ChangesWindow files={[]} withoutPr={{ ahead: 8, branch: "dev/v3" }} onCreatePr={onCreatePr} onReview={vi.fn()} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable />);
    expect(screen.getByText("8 commits on dev/v3 without a PR")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create PR…" }));
    expect(onCreatePr).toHaveBeenCalledOnce();
    unmount();
    render(<ChangesWindow files={[]} withoutPr={{ ahead: 1, branch: "feat" }} onCreatePr={vi.fn()} onReview={vi.fn()} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable />);
    expect(screen.getByText("1 commit on feat without a PR")).toBeTruthy();
    cleanup();
    render(<ChangesWindow files={[]} withoutPr={null} onCreatePr={vi.fn()} onReview={vi.fn()} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable />);
    expect(screen.queryByText(/without a PR/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Create PR…" })).toBeNull();
  });

  it("the Changes stripe button carries a dot and says why while commits wait for a PR", () => {
    const changes = (note: string | null) => rightItems(false, note).find((i) => i.id === "changes")!;
    expect(changes(null).dot).toBeFalsy();
    expect(changes(null).label).toBe("Changes");
    expect(changes("8 commits without a PR").dot).toBe(true);
    expect(changes("8 commits without a PR").label).toBe("Changes · 8 commits without a PR");
  });

  it("Changes: summary line, status letters, Review waits for v3.1", () => {
    const files = changedFiles("12\t3\tsrc/a.ts\n40\t0\tsrc/new.ts\n", " M src/a.ts\nA  src/new.ts\n?? notes.md\n");
    expect(files.map((f) => [f.status, f.path, f.added, f.removed])).toEqual([["M", "src/a.ts", 12, 3], ["A", "src/new.ts", 40, 0], ["?", "notes.md", 0, 0]]);
    render(<ChangesWindow files={files} onReview={vi.fn()} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable={false} />);
    expect(screen.getByText("vs HEAD")).toBeTruthy();
    expect(screen.getByText(/^3 files ·/)).toBeTruthy();
    expect((screen.getByText("Review changes").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("Summary: the changed count opens the review; plain text when there is no review", () => {
    const onReview = vi.fn();
    render(sum(facts(), { onReview }));
    const count = screen.getByRole("button", { name: "3 changed — open the review" });
    fireEvent.click(count);
    expect(onReview).toHaveBeenCalledOnce();
    cleanup();
    render(sum(facts()));
    expect(screen.queryByRole("button", { name: /3 changed/ })).toBeNull();
    expect(screen.getByText("3 changed")).toBeTruthy();
  });

  it("Changes: every file row is a button that opens the review at that file", () => {
    const onReview = vi.fn();
    const files = changedFiles("12\t3\tsrc/a.ts\n", " M src/a.ts\n?? notes.md\n");
    render(<ChangesWindow files={files} onReview={onReview} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable />);
    fireEvent.click(screen.getByRole("button", { name: "Review src/a.ts" }));
    expect(onReview).toHaveBeenLastCalledWith("src/a.ts");
    screen.getByRole("button", { name: "Review notes.md" }).focus();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Review notes.md");
    fireEvent.click(screen.getByText("Review changes"));
    expect(onReview).toHaveBeenLastCalledWith();
  });

  it("Changes: files past the cap are counted in the total and named, never dropped silently", () => {
    render(<ChangesWindow files={[{ status: "M", path: "a.ts", added: 1, removed: 0 }]} more={7} onReview={vi.fn()} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable />);
    expect(screen.getByText(/^8 files/)).toBeTruthy();
    expect(screen.getByText("7 more files not listed")).toBeTruthy();
  });

  it("Summary: the Git section's tooltip names where its count comes from", () => {
    render(sum(facts()));
    expect(screen.getByText("Git").getAttribute("title")).toBe("git in the session's folder · the changed count is the Changes list's");
  });

  it("Changes: without a review the rows are disabled with the reason", () => {
    render(<ChangesWindow files={[{ status: "M", path: "a.ts", added: 1, removed: 0 }]} onReview={vi.fn()} onCommit={vi.fn()} onHide={vi.fn()} reviewAvailable={false} />);
    const row = screen.getByRole("button", { name: "Review a.ts" }) as HTMLButtonElement;
    expect(row.disabled).toBe(true);
    expect(row.title).toBe("Review arrives with the next version");
  });

  it("Children: the count in words, the lines, and the note on provenance", () => {
    const onHide = vi.fn();
    render(<ChildrenWindow noun="1 subagent" onHide={onHide} children={[{ id: "a", label: "Explore", kind: "subagent", state: "working", source: "hook" }]} />);
    expect(screen.getByText("1 subagent")).toBeTruthy();
    expect(screen.getByText("Explore")).toBeTruthy();
    expect(screen.getByText(/never guessed/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Hide ⌘I"));
    expect(onHide).toHaveBeenCalledOnce();
  });
});
