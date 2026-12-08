import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReviewFileJson, ReviewJson } from "../ipc.js";
import { Review, REVIEW_COLLAPSE_OVER, type ReviewActions } from "./review.js";
import { REVIEW_POLL_MS, ReviewHost } from "./adapter/ReviewHost.js";
import { createReviewDrafts } from "./review-drafts.js";

afterEach(cleanup);

const FILES: ReviewFileJson[] = [
  {
    path: "src/engine/ingest.ts",
    status: "M",
    added: 2,
    removed: 1,
    hunks: [
      { oldStart: 40, newStart: 40, lines: [" a", "-b", "+c"], layer: "committed", hash: "h1", header: "@@ -40,2 +40,2 @@ export function ingest" },
      { oldStart: 60, newStart: 60, lines: ["+d"], layer: "unstaged", hash: "h2", header: "@@ -60 +60 @@" },
    ],
  },
  { path: "src/engine/store.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["+s"], layer: "staged", hash: "h3", header: "@@ -1 +1 @@" }] },
  { path: "notes.md", status: "?", added: 1, removed: 0, hunks: [{ oldStart: 0, newStart: 1, lines: ["+n"], layer: "unstaged", hash: "h4", header: "@@ -0,0 +1 @@" }] },
];

function on(over: Partial<ReviewActions> = {}): ReviewActions {
  return { setScope: vi.fn(), stage: vi.fn(), unstage: vi.fn(), discard: vi.fn(), undo: vi.fn(), commit: vi.fn(), createPr: vi.fn(), ...over };
}

describe("Review", () => {
  it("the file tree with the Marker, hunks by layer with the actions that fit them", () => {
    const o = on();
    render(<Review title="v3 engine" scope="worktree" files={FILES} shared={[]} running={false} loading={false} error={null} undoable={false} on={o} />);
    expect(screen.getByText("Review · v3 engine")).toBeTruthy();
    expect(screen.getByRole("treeitem", { current: true }).textContent).toContain("ingest.ts");
    fireEvent.click(screen.getAllByText("Stage hunk")[0]);
    expect(o.stage).toHaveBeenCalledWith("src/engine/ingest.ts", "h2");
    fireEvent.click(screen.getByRole("treeitem", { name: /notes\.md/ }));
    expect(screen.getByRole("treeitem", { current: true }).textContent).toContain("notes.md");
    fireEvent.click(screen.getByText("Unstage hunk"));
    expect(o.unstage).toHaveBeenCalledWith("src/engine/store.ts", "h3");
    expect(screen.getAllByText("Stage hunk")).toHaveLength(2);
    expect(screen.getAllByText("committed").length).toBe(1);
    fireEvent.click(screen.getByText("Commit 1 staged…"));
    expect(o.commit).toHaveBeenCalled();
    fireEvent.click(screen.getByText("Create PR"));
    expect(o.createPr).toHaveBeenCalled();
    expect(screen.getByText("Rewind stays in the terminal")).toBeTruthy();
    expect(screen.queryByText("Ask Codex to review")).toBeNull();
  });

  it("no Create PR for a session whose PR is already open", () => {
    render(<Review title="t" scope="worktree" files={FILES} shared={[]} running={false} loading={false} error={null} undoable={false} on={on({ createPr: undefined })} />);
    expect(screen.queryByText("Create PR")).toBeNull();
  });

  it("opened at a file: that file is selected and expanded; a new target moves the selection", () => {
    const props = { title: "t", scope: "worktree" as const, files: FILES, shared: [], running: false, loading: false, error: null, undoable: false, on: on() };
    const { rerender } = render(<Review {...props} focus={{ file: "notes.md", seq: 1 }} />);
    expect(screen.getByRole("treeitem", { current: true }).textContent).toContain("notes.md");
    fireEvent.click(screen.getByLabelText("Collapse src/engine/store.ts"));
    rerender(<Review {...props} focus={{ file: "src/engine/store.ts", seq: 2 }} />);
    expect(screen.getByRole("treeitem", { current: true }).textContent).toContain("store.ts");
    expect(screen.getByLabelText("Collapse src/engine/store.ts")).toBeTruthy();
  });

  it("a file target that is not loaded yet is selected once the files arrive", () => {
    const props = { title: "t", scope: "worktree" as const, shared: [], running: false, error: null, undoable: false, on: on(), focus: { file: "notes.md", seq: 1 } };
    const { rerender } = render(<Review {...props} files={[]} loading />);
    rerender(<Review {...props} files={FILES} loading={false} />);
    expect(screen.getByRole("treeitem", { current: true }).textContent).toContain("notes.md");
  });

  it("while a turn runs: the strip says so and every change action is locked with the reason", () => {
    render(<Review title="t" scope="worktree" files={FILES} shared={[]} running loading={false} error={null} undoable on={on()} />);
    expect(screen.getByText("A turn is running — stage and discard unlock when it ends")).toBeTruthy();
    for (const label of ["Stage hunk", "Discard hunk", "Unstage hunk", "Stage file", "Discard", "Undo"])
      for (const b of screen.getAllByText(label)) {
        const btn = b.closest("button")!;
        expect(btn.disabled, label).toBe(true);
        expect(btn.title).toBe("Unlocks when the turn ends");
      }
  });

  it("a line comment becomes a draft for this review; without a way to send it cannot be written", () => {
    const add = vi.fn();
    const comments = { drafts: [], target: "chat" as const, sending: false, error: null, add, edit: vi.fn(), remove: vi.fn(), send: vi.fn() };
    const { unmount } = render(<Review title="t" scope="worktree" files={FILES.slice(2)} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} comments={comments} />);
    fireEvent.click(screen.getByText("Comment"));
    const box = screen.getByLabelText("Comment on notes.md line 1");
    fireEvent.change(box, { target: { value: "say why" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(add).toHaveBeenCalledWith("notes.md", 1, "say why");
    expect(screen.queryByLabelText("Comment on notes.md line 1")).toBeNull();
    // Zero drafts: nothing to send.
    expect((screen.getByRole("button", { name: "Send to agent (0)" }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    render(<Review title="t" scope="worktree" files={FILES.slice(2)} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} />);
    expect((screen.getByText("Comment").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /Send to agent/ })).toBeNull();
  });

  it("drafts show file and line, can be edited and removed, and go together with Send to agent (N); one on a file no longer changed is marked", () => {
    const c = {
      drafts: [
        { id: "1", file: "notes.md", line: 1, text: "say why" },
        { id: "2", file: "gone.ts", line: 7, text: "and here" },
        { id: "3", file: "notes.md", line: 1, text: "   " },
      ],
      target: "terminal" as const,
      sending: false,
      error: null,
      add: vi.fn(),
      edit: vi.fn(),
      remove: vi.fn(),
      send: vi.fn(),
    };
    render(<Review title="t" scope="uncommitted" files={FILES} shared={[]} running loading={false} error={null} undoable={false} on={on()} comments={c} />);
    expect(screen.getByText("gone.ts:7")).toBeTruthy();
    expect(screen.getAllByText("file no longer changed")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Edit comment on notes.md line 1", { selector: "[data-draft='1']" }), { target: { value: "say why, please" } });
    expect(c.edit).toHaveBeenCalledWith("1", "say why, please");
    fireEvent.click(screen.getByRole("button", { name: "Remove comment on gone.ts line 7" }));
    expect(c.remove).toHaveBeenCalledWith("2");
    // The empty draft is not counted.
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (2)" }));
    expect(c.send).toHaveBeenCalled();
    expect(screen.getByText("Typed into the session's terminal — sent when the turn ends")).toBeTruthy();
  });

  it("a hunk that only removes lines is commented at its old line; the draft says so", () => {
    const add = vi.fn();
    const files: ReviewFileJson[] = [{ path: "gone.ts", status: "M", added: 0, removed: 2, hunks: [{ oldStart: 12, newStart: 11, lines: ["-a", "-b"], layer: "unstaged", hash: "hx", header: "@@ -12,2 +11,0 @@" }] }];
    const c = { drafts: [{ id: "1", file: "gone.ts", line: 12, side: "old" as const, text: "why?" }], target: "chat" as const, sending: false, error: null, add, edit: vi.fn(), remove: vi.fn(), send: vi.fn() };
    render(<Review title="t" scope="uncommitted" files={files} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} comments={c} />);
    fireEvent.click(screen.getByText("Comment"));
    const box = screen.getByLabelText("Comment on gone.ts old line 12");
    fireEvent.change(box, { target: { value: "why removed" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(add).toHaveBeenCalledWith("gone.ts", 12, "why removed", "old");
    expect(screen.getByText("gone.ts:12 (old)")).toBeTruthy();
    expect(screen.getByLabelText("Edit comment on gone.ts old line 12")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove comment on gone.ts old line 12" })).toBeTruthy();
  });

  it("while a send is in flight its drafts cannot be edited or removed and Send is off; a newer draft stays editable", () => {
    const c = {
      drafts: [
        { id: "1", file: "notes.md", line: 1, text: "being sent" },
        { id: "2", file: "notes.md", line: 1, text: "written meanwhile" },
      ],
      target: "chat" as const,
      sending: true,
      locked: ["1"],
      error: null,
      add: vi.fn(),
      edit: vi.fn(),
      remove: vi.fn(),
      send: vi.fn(),
    };
    render(<Review title="t" scope="uncommitted" files={FILES} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} comments={c} />);
    const [sent, fresh] = screen.getAllByLabelText("Edit comment on notes.md line 1") as HTMLInputElement[];
    expect(sent.readOnly).toBe(true);
    expect(fresh.readOnly).toBe(false);
    const [rmSent, rmFresh] = screen.getAllByRole("button", { name: "Remove comment on notes.md line 1" }) as HTMLButtonElement[];
    expect(rmSent.disabled).toBe(true);
    expect(rmFresh.disabled).toBe(false);
    expect((screen.getByRole("button", { name: /Sending/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a failed send keeps the drafts and says why", () => {
    const c = { drafts: [{ id: "1", file: "notes.md", line: 1, text: "x" }], target: "chat" as const, sending: false, error: "Not sent: boom", add: vi.fn(), edit: vi.fn(), remove: vi.fn(), send: vi.fn() };
    render(<Review title="t" scope="uncommitted" files={FILES} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} comments={c} />);
    expect(screen.getByRole("alert").textContent).toBe("Not sent: boom");
    expect(screen.getByText("notes.md:1")).toBeTruthy();
  });

  it("j / k move to the next / previous file in tree order and scroll it into view; never from a text field or with a modifier", () => {
    const spy = vi.fn();
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      const comments = { drafts: [{ id: "1", file: "notes.md", line: 1, text: "x" }], target: "chat" as const, sending: false, error: null, add: vi.fn(), edit: vi.fn(), remove: vi.fn(), send: vi.fn() };
      render(<Review title="t" scope="uncommitted" files={FILES} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} comments={comments} />);
      const current = () => screen.getByRole("treeitem", { current: true }).textContent;
      expect(current()).toContain("ingest.ts");
      fireEvent.keyDown(window, { key: "j" });
      expect(current()).toContain("store.ts");
      expect(spy).toHaveBeenCalledWith({ block: "nearest" });
      fireEvent.keyDown(window, { key: "j" });
      expect(current()).toContain("notes.md");
      fireEvent.keyDown(window, { key: "j" });
      expect(current()).toContain("notes.md");
      fireEvent.keyDown(window, { key: "k" });
      expect(current()).toContain("store.ts");
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      expect(current()).toContain("store.ts");
      fireEvent.keyDown(screen.getByLabelText("Edit comment on notes.md line 1"), { key: "k" });
      expect(current()).toContain("store.ts");
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });

  it("Branch vs main offers its candidate bases when there are two or more", () => {
    const setBase = vi.fn();
    const props = { title: "t", files: FILES, shared: [], running: false, loading: false, error: null, undoable: false, on: on({ setBase }) };
    const { rerender } = render(<Review {...props} scope="worktree" bases={["origin/main", "main", "origin/dev"]} base={null} />);
    const pick = screen.getByLabelText("Compare with") as HTMLSelectElement;
    expect([...pick.options].map((o) => o.value)).toEqual(["origin/main", "main", "origin/dev"]);
    expect(pick.value).toBe("origin/main");
    fireEvent.change(pick, { target: { value: "main" } });
    expect(setBase).toHaveBeenCalledWith("main");
    rerender(<Review {...props} scope="worktree" bases={["origin/main"]} base={null} />);
    expect(screen.queryByLabelText("Compare with")).toBeNull();
    rerender(<Review {...props} scope="uncommitted" bases={["origin/main", "main"]} base={null} />);
    expect(screen.queryByLabelText("Compare with")).toBeNull();
  });

  it("Branch vs main with a default base shows it selected; without a main line it asks to choose, even with one candidate", () => {
    const setBase = vi.fn();
    const props = { title: "t", files: FILES, shared: [], running: false, loading: false, error: null, undoable: false, on: on({ setBase }) };
    const { rerender } = render(<Review {...props} scope="worktree" bases={["origin/main", "main"]} baseDefault="main" base={null} />);
    expect((screen.getByLabelText("Compare with") as HTMLSelectElement).value).toBe("main");
    rerender(<Review {...props} scope="worktree" bases={["origin/dev"]} baseDefault={null} base={null} />);
    const pick = screen.getByLabelText("Compare with") as HTMLSelectElement;
    expect(pick.value).toBe("");
    expect(pick.options[0].textContent).toBe("Choose a base");
    fireEvent.change(pick, { target: { value: "origin/dev" } });
    expect(setBase).toHaveBeenCalledWith("origin/dev");
    rerender(<Review {...props} scope="worktree" bases={["origin/dev"]} baseDefault={null} base="origin/dev" />);
    expect((screen.getByLabelText("Compare with") as HTMLSelectElement).value).toBe("origin/dev");
  });

  it("split layout, scope change, shared worktree warning, empty scope, Codex review", () => {
    const o = on({ agentReview: vi.fn() });
    const { unmount } = render(<Review title="t" scope="worktree" files={FILES.slice(0, 1)} shared={["claude/w/s2"]} running={false} loading={false} error={null} undoable={false} on={o} />);
    expect(screen.getByText(/Another session works in this worktree/)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Split" }));
    expect(screen.getAllByText("b").length + screen.getAllByText("c").length).toBeGreaterThanOrEqual(2);
    fireEvent.click(screen.getByRole("radio", { name: "Staged" }));
    expect(o.setScope).toHaveBeenCalledWith("staged");
    fireEvent.click(screen.getByText("Ask Codex to review"));
    expect(o.agentReview).toHaveBeenCalled();
    unmount();
    render(<Review title="t" scope="staged" files={[]} shared={[]} running={false} loading={false} error={null} undoable={false} on={on()} />);
    expect(screen.getByText("No changes in this scope.")).toBeTruthy();
  });
});

describe("Review: what it compares with, and large reviews", () => {
  const base = { title: "t", shared: [], running: false, loading: false, error: null, undoable: false, on: on() };

  it("offers Uncommitted first and names the base it compared with", () => {
    render(<Review {...base} scope="worktree" files={FILES} compare={{ ref: "origin/dev/v3", sha: "abc1234def567", note: null, omitted: 0 }} />);
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Uncommitted", "This turn", "Session", "Branch vs main", "Staged", "Unified", "Split"]);
    expect(screen.getByText("Compared with origin/dev/v3 (abc1234)")).toBeTruthy();
  });

  it("a scope that cannot compare says why instead of showing no changes", () => {
    render(<Review {...base} scope="session" files={[]} compare={{ ref: null, sha: null, note: "The commit this session started on was not found.", omitted: 0 }} />);
    expect(screen.getByRole("status").textContent).toContain("The commit this session started on was not found.");
    expect(screen.queryByText("No changes in this scope.")).toBeNull();
  });

  it("past the collapse threshold every card starts closed but the one opened at; omitted files say so", () => {
    const many: ReviewFileJson[] = Array.from({ length: REVIEW_COLLAPSE_OVER + 1 }, (_, i) => ({ path: `f${String(i).padStart(2, "0")}.ts`, status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: [`+x${i}`], layer: "unstaged", hash: `h${i}`, header: "@@" }] }));
    many.push({ path: "zz-huge.ts", status: "M", added: 90000, removed: 0, hunks: [], omitted: true });
    render(<Review {...base} scope="worktree" files={many} focus={{ file: "f03.ts", seq: 1 }} compare={{ ref: "main", sha: null, note: null, omitted: 1 }} />);
    expect(screen.getByLabelText("Collapse f03.ts")).toBeTruthy();
    expect(screen.getByLabelText("Expand f00.ts")).toBeTruthy();
    expect(screen.queryByText("+x0")).toBeNull();
    fireEvent.click(screen.getByLabelText("Expand zz-huge.ts"));
    expect(screen.getByText(/Too large to show here/)).toBeTruthy();
    expect(screen.getByText(/1 file too large to show/)).toBeTruthy();
  });

  it("files past the file cap are counted, the same words as the Changes list", () => {
    render(<Review {...base} scope="uncommitted" files={FILES} compare={{ ref: "HEAD", sha: null, note: null, omitted: 0, more: 7 }} />);
    expect(screen.getByText("7 more files not listed")).toBeTruthy();
  });

  it("opened at a file, the card scrolls only as far as it must, so Scope and Layout stay in view", () => {
    const spy = vi.fn();
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = spy;
    try {
      render(<Review {...base} scope="uncommitted" files={FILES} focus={{ file: "notes.md", seq: 1 }} />);
      expect(spy).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });

  it("a small review stays open", () => {
    render(<Review {...base} scope="worktree" files={FILES} />);
    expect(screen.getAllByLabelText(/^Collapse /)).toHaveLength(FILES.length);
  });
});

describe("ReviewHost", () => {
  const io = () => ({
    sessionReview: vi.fn(async (_k: string, _s: string, _since?: string): Promise<ReviewJson> => ({ files: FILES, shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, fingerprint: "fp1" })),
    reviewAct: vi.fn(async () => ""),
    reviewUndo: vi.fn(async () => ""),
    reviewCommit: vi.fn(async () => ""),
  });

  it("opens on Uncommitted — the files the count it was opened from counts — and goes back to it on every open", async () => {
    const x = io();
    const props = { sessionKey: "claude/w/s", title: "t", running: false, toast: vi.fn(), askMessage: vi.fn(), createPr: vi.fn(), io: x };
    const { rerender } = render(<ReviewHost {...props} focus={{ seq: 1 }} />);
    await waitFor(() => expect(x.sessionReview).toHaveBeenCalledWith("claude/w/s", "uncommitted"));
    fireEvent.click(screen.getByRole("radio", { name: "Branch vs main" }));
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree"));
    rerender(<ReviewHost {...props} focus={{ file: "notes.md", seq: 2 }} />);
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "uncommitted"));
  });

  it("while a turn runs it polls with the last fingerprint and keeps what it shows when nothing changed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const x = io();
      render(<ReviewHost sessionKey="claude/w/s" title="t" running toast={vi.fn()} askMessage={vi.fn()} createPr={vi.fn()} io={x} />);
      await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(1));
      x.sessionReview.mockResolvedValue({ unchanged: true, fingerprint: "fp1" });
      await act(async () => void vi.advanceTimersByTime(REVIEW_POLL_MS));
      await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(2));
      expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "uncommitted", "fp1");
      expect(screen.getAllByRole("treeitem")).toHaveLength(FILES.length);
      expect(screen.queryByText("Reading the changes…")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a tab switch mid-load never shows or acts on the other session's files: actions wait for the new session's own read", async () => {
    const x = io();
    const pending: { key: string; resolve: (r: ReviewJson) => void }[] = [];
    x.sessionReview.mockImplementation((k: string) => new Promise<ReviewJson>((resolve) => pending.push({ key: k, resolve })));
    const props = { title: "t", running: false, toast: vi.fn(), askMessage: vi.fn(), createPr: vi.fn(), io: x };
    const { rerender } = render(<ReviewHost {...props} sessionKey="claude/w/a" />);
    await waitFor(() => expect(pending).toHaveLength(1));
    await act(async () => pending[0].resolve({ files: FILES, shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, more: 0, fingerprint: "a" }));
    await waitFor(() => expect(screen.getAllByText("Discard").length).toBeGreaterThan(0));
    // The same host now shows session b, whose read has not come back yet.
    rerender(<ReviewHost {...props} sessionKey="claude/w/b" />);
    await waitFor(() => expect(pending).toHaveLength(2));
    expect(screen.queryByText("src/engine/ingest.ts")).toBeNull();
    for (const b of screen.queryAllByRole("button", { name: /Discard|Stage|Commit|Create PR/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
    // a's late answer is not b's data.
    await act(async () => pending[0].resolve({ files: FILES, shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, more: 0, fingerprint: "a" }));
    expect(screen.queryByText("src/engine/ingest.ts")).toBeNull();
    const own: ReviewFileJson[] = [{ path: "b.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["+b"], layer: "unstaged", hash: "hb", header: "@@ -1 +1 @@" }] }];
    await act(async () => pending[1].resolve({ files: own, shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, more: 0, fingerprint: "b" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(x.reviewAct).toHaveBeenCalledWith("claude/w/b", "discard", "b.ts", undefined, undefined);
  });

  it("a scope switch mid-load disables every action until that scope's files are read", async () => {
    const x = io();
    render(<ReviewHost sessionKey="claude/w/s" title="t" running={false} toast={vi.fn()} askMessage={vi.fn()} createPr={vi.fn()} io={x} />);
    await waitFor(() => expect(screen.getAllByText("Discard").length).toBeGreaterThan(0));
    let resolve: (r: ReviewJson) => void = () => {};
    x.sessionReview.mockImplementationOnce(() => new Promise<ReviewJson>((r) => (resolve = r)));
    fireEvent.click(screen.getByRole("radio", { name: "Staged" }));
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "staged"));
    for (const b of screen.queryAllByRole("button", { name: /Discard|Stage|Unstage|Commit|Create PR/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
    await act(async () => resolve({ files: [FILES[1]], shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, more: 0, fingerprint: "s" }));
    await waitFor(() => expect((screen.getByText("Unstage hunk").closest("button") as HTMLButtonElement).disabled).toBe(false));
  });

  it("a review the CLI refuses (git failed or timed out) is shown as an error, not as no changes", async () => {
    const x = io();
    x.sessionReview.mockRejectedValueOnce(new Error("git diff failed: timed out after 5 s"));
    render(<ReviewHost sessionKey="claude/w/s" title="t" running={false} toast={vi.fn()} askMessage={vi.fn()} createPr={vi.fn()} io={x} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("timed out after 5 s"));
    expect(screen.queryByText("No changes in this scope.")).toBeNull();
  });

  it("reads the scope, acts, re-reads, offers undo after a discard, commits with a message, shows refusals", async () => {
    const io = {
      sessionReview: vi.fn(async (): Promise<ReviewJson> => ({ files: FILES, shared: [], base: "abc", baseRef: "main", note: null, omitted: 0, fingerprint: "f" })),
      reviewAct: vi.fn(async (_k: string, a: string) => (a === "discard" ? "discarded a change in notes.md" : "staged a change in notes.md")),
      reviewUndo: vi.fn(async () => "restored the last discard in notes.md"),
      reviewCommit: vi.fn(async () => "1a2b3c4"),
    };
    const toast = vi.fn();
    let ask: ((m: string) => void) | null = null;
    render(<ReviewHost sessionKey="claude/w/s" title="t" running={false} toast={toast} askMessage={(f) => (ask = f)} createPr={vi.fn()} io={io} />);
    await waitFor(() => expect(screen.getByText("3 files changed")).toBeTruthy());
    fireEvent.click(screen.getAllByText("Discard hunk")[0]);
    await waitFor(() => expect(screen.getByText("Undo")).toBeTruthy());
    expect(toast).toHaveBeenCalledWith({ tone: "ok", text: "Discarded a change in notes.md" });
    expect(io.sessionReview.mock.calls.length).toBeGreaterThan(1);
    fireEvent.click(screen.getByText("Undo"));
    await waitFor(() => expect(screen.queryByText("Undo")).toBeNull());
    fireEvent.click(screen.getByText("Commit 1 staged…"));
    await act(async () => ask!("feat: x"));
    expect(io.reviewCommit).toHaveBeenCalledWith("claude/w/s", "feat: x");
    expect(toast).toHaveBeenCalledWith({ tone: "ok", text: "Committed 1a2b3c4" });
    io.reviewAct.mockRejectedValueOnce(new Error("a turn is running — this unlocks when it ends"));
    fireEvent.click(screen.getAllByText("Stage hunk")[0]);
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ tone: "alert", text: "a turn is running — this unlocks when it ends" }));
    fireEvent.click(screen.getByRole("radio", { name: "This turn" }));
    await waitFor(() => expect(io.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "turn"));
  });
});

describe("Review: whole files", () => {
  const WHOLE: ReviewFileJson[] = [
    { path: "img.png", status: "M", added: 0, removed: 0, hunks: [], layers: ["unstaged"], hash: "f-img", preview: "binary" },
    { path: "link", status: "?", added: 0, removed: 0, hunks: [], layers: ["unstaged"], hash: "f-link", preview: "link" },
    { path: "moved.ts", status: "R", added: 0, removed: 0, hunks: [], layers: ["staged"], hash: "f-moved" },
  ];

  it("a binary file or a link has no lines but keeps its buttons; a staged pure rename counts for Commit and can be unstaged", () => {
    const o = on();
    render(<Review title="t" scope="uncommitted" files={WHOLE} shared={[]} running={false} loading={false} error={null} undoable={false} on={o} />);
    expect(screen.getByText("Binary file — no preview")).toBeTruthy();
    expect(screen.getByText("A link — no preview")).toBeTruthy();
    const stage = screen.getAllByRole("button", { name: "Stage file" }) as HTMLButtonElement[];
    expect(stage.map((b) => b.disabled)).toEqual([false, false, true]);
    fireEvent.click(stage[0]);
    expect(o.stage).toHaveBeenCalledWith("img.png");
    fireEvent.click(screen.getAllByRole("button", { name: "Discard" })[1]);
    expect(o.discard).toHaveBeenCalledWith("link");
    const unstage = screen.getAllByRole("button", { name: "Unstage file" });
    expect(unstage).toHaveLength(1);
    fireEvent.click(unstage[0]);
    expect(o.unstage).toHaveBeenCalledWith("moved.ts");
    expect((screen.getByText("Commit 1 staged…").closest("button") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a whole-file action carries the hash of the file as shown; a hunk action carries the hunk", async () => {
    const files: ReviewFileJson[] = [{ path: "b.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["+b"], layer: "unstaged", hash: "hb", header: "@@ -1 +1 @@" }], layers: ["unstaged"], hash: "f-b" }];
    const x = {
      sessionReview: vi.fn(async (): Promise<ReviewJson> => ({ files, shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, fingerprint: "f" })),
      reviewAct: vi.fn(async () => ""),
      reviewUndo: vi.fn(async () => ""),
      reviewCommit: vi.fn(async () => ""),
    };
    render(<ReviewHost sessionKey="claude/w/s" title="t" running={false} toast={vi.fn()} askMessage={vi.fn()} createPr={vi.fn()} io={x} />);
    await waitFor(() => expect((screen.getByRole("button", { name: "Discard" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(x.reviewAct).toHaveBeenLastCalledWith("claude/w/s", "discard", "b.ts", undefined, "f-b");
    await waitFor(() => expect((screen.getByText("Stage hunk").closest("button") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByText("Stage hunk"));
    expect(x.reviewAct).toHaveBeenLastCalledWith("claude/w/s", "stage", "b.ts", "hb", undefined);
  });

  it("while a turn runs the next poll is scheduled only after the previous read settled", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const x = {
        sessionReview: vi.fn(async (_k: string, _s: string, _since?: string): Promise<ReviewJson> => ({ files: FILES, shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, fingerprint: "fp1" })),
        reviewAct: vi.fn(async () => ""),
        reviewUndo: vi.fn(async () => ""),
        reviewCommit: vi.fn(async () => ""),
      };
      render(<ReviewHost sessionKey="claude/w/s" title="t" running toast={vi.fn()} askMessage={vi.fn()} createPr={vi.fn()} io={x} />);
      await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(1));
      let settle: (r: ReviewJson) => void = () => {};
      x.sessionReview.mockImplementationOnce(() => new Promise<ReviewJson>((r) => (settle = r)));
      await act(async () => void vi.advanceTimersByTime(REVIEW_POLL_MS));
      await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(2));
      // A slow read: no other read starts while it runs, however long it takes.
      await act(async () => void vi.advanceTimersByTime(REVIEW_POLL_MS * 3));
      expect(x.sessionReview).toHaveBeenCalledTimes(2);
      await act(async () => settle({ unchanged: true, fingerprint: "fp1" }));
      expect(screen.getAllByRole("treeitem")).toHaveLength(FILES.length);
      await act(async () => void vi.advanceTimersByTime(REVIEW_POLL_MS));
      await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(3));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ReviewHost: comments batched into one prompt (3.1)", () => {
  const io = (files: ReviewFileJson[] = FILES) => ({
    sessionReview: vi.fn(async (_k: string, _s: string, _since?: string, _repo?: string, base?: string): Promise<ReviewJson> => ({ files, shared: [], base: null, baseRef: base ?? "HEAD", note: null, omitted: 0, fingerprint: "fp1" })),
    reviewAct: vi.fn(async () => ""),
    reviewUndo: vi.fn(async () => ""),
    reviewCommit: vi.fn(async () => ""),
  });
  const props = { title: "t", running: false, toast: vi.fn(), askMessage: vi.fn(), createPr: vi.fn() };
  const write = (file: string, line: number, text: string, nth = 0) => {
    fireEvent.click(screen.getAllByText("Comment")[nth]);
    const box = screen.getByLabelText(`Comment on ${file} line ${line}`);
    fireEvent.change(box, { target: { value: text } });
    fireEvent.keyDown(box, { key: "Enter" });
  };

  it("collects comments and sends all of them as one prompt; clears them only on success, keeps them with the reason on failure", async () => {
    const send = vi.fn(async (_t: string) => {});
    send.mockRejectedValueOnce(new Error("the chat is closed"));
    render(<ReviewHost {...props} sessionKey="claude/w/s" io={io()} send={send} sendTarget="chat" />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("src/engine/ingest.ts", 40, "say why");
    write("notes.md", 1, "drop this", 3);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (2)" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Not sent: the chat is closed"));
    expect(send).toHaveBeenCalledWith("1. In `src/engine/ingest.ts` (hunk at line 40): say why\n2. In `notes.md` (hunk at line 1): drop this");
    expect(screen.getByText("notes.md:1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (2)" }));
    await waitFor(() => expect(screen.queryByText("notes.md:1")).toBeNull());
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drafts belong to one session and checkout: another session's review never sends them", async () => {
    const send = vi.fn(async (_t: string) => {});
    const x = io();
    const { rerender } = render(<ReviewHost {...props} sessionKey="claude/w/a" io={x} send={send} sendTarget="chat" />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("notes.md", 1, "from a", 3);
    expect(screen.getByText("notes.md:1")).toBeTruthy();
    rerender(<ReviewHost {...props} sessionKey="claude/w/a" repo="/r/other" io={x} send={send} sendTarget="chat" />);
    expect(screen.queryByText("notes.md:1")).toBeNull();
    rerender(<ReviewHost {...props} sessionKey="claude/w/b" io={x} send={send} sendTarget="chat" />);
    expect(screen.queryByText("notes.md:1")).toBeNull();
    await waitFor(() => expect((screen.getAllByText("Comment")[0].closest("button") as HTMLButtonElement).disabled).toBe(false));
    write("src/engine/store.ts", 1, "from b", 2);
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (1)" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("In `src/engine/store.ts` (hunk at line 1): from b"));
    expect(send.mock.calls.flat().join(" ")).not.toContain("from a");
  });

  it("to a terminal the prompt is one line, even for a path with a newline; nothing of the diff goes with it", async () => {
    const files: ReviewFileJson[] = [{ path: "evil\nrm -rf ~.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 5, lines: ["+SECRET_LINE"], layer: "unstaged", hash: "h", header: "@@ -1 +5 @@" }] }];
    const send = vi.fn(async (_t: string) => {});
    render(<ReviewHost {...props} sessionKey="claude/w/s" io={io(files)} send={send} sendTarget="terminal" />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("evil rm -rf ~.ts", 5, "first"); // the label reads the newline as a space
    write("evil rm -rf ~.ts", 5, "second"); // the label reads the newline as a space
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (2)" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    const text = send.mock.calls[0][0];
    expect(text).not.toMatch(/[\r\n]/);
    expect(text).not.toContain("SECRET_LINE");
    expect(text).toBe("1. In `evil?rm -rf ~.ts` (hunk at line 5): first  2. In `evil?rm -rf ~.ts` (hunk at line 5): second");
  });

  it("a prompt over the cap is refused with a message and nothing is sent or dropped", async () => {
    const send = vi.fn(async (_t: string) => {});
    render(<ReviewHost {...props} sessionKey="claude/w/s" io={io()} send={send} sendTarget="chat" />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("notes.md", 1, "x".repeat(8100), 3);
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (1)" }));
    expect(screen.getByRole("alert").textContent).toMatch(/^Too long to send at once/);
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByText("notes.md:1")).toBeTruthy();
  });

  it("drafts in the window's store survive leaving the review and coming back, and stay with their own session and checkout", async () => {
    const store = createReviewDrafts();
    const send = vi.fn(async (_t: string) => {});
    const x = io();
    const first = render(<ReviewHost {...props} sessionKey="claude/w/a" io={x} send={send} sendTarget="terminal" drafts={store} />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("notes.md", 1, "kept across views", 3);
    first.unmount();
    // Another session's and another checkout's review never show it.
    const other = render(<ReviewHost {...props} sessionKey="claude/w/b" io={x} send={send} sendTarget="terminal" drafts={store} />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    expect(screen.queryByText("notes.md:1")).toBeNull();
    other.unmount();
    const checkout = render(<ReviewHost {...props} sessionKey="claude/w/a" repo="/r/other" io={x} send={send} sendTarget="terminal" drafts={store} />);
    expect(screen.queryByText("notes.md:1")).toBeNull();
    checkout.unmount();
    render(<ReviewHost {...props} sessionKey="claude/w/a" io={x} send={send} sendTarget="terminal" drafts={store} />);
    expect(screen.getByText("notes.md:1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (1)" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("In `notes.md` (hunk at line 1): kept across views"));
    await waitFor(() => expect(screen.queryByText("notes.md:1")).toBeNull());
    expect(store.list("claude/w/a", undefined)).toEqual([]);
  });

  it("a review of one named checkout names the checkout's folder in front of the path", async () => {
    const send = vi.fn(async (_t: string) => {});
    render(<ReviewHost {...props} sessionKey="claude/w/s" repo="/Users/me/code/web" io={io()} send={send} sendTarget="chat" />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("notes.md", 1, "here", 3);
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (1)" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("In `web/notes.md` (hunk at line 1): here"));
  });

  it("a send in flight survives leaving and reopening the review: Send stays off, its drafts stay locked, one written meanwhile stays after", async () => {
    const store = createReviewDrafts();
    let done: () => void = () => {};
    const send = vi.fn((_t: string) => new Promise<void>((r) => (done = r)));
    const x = io();
    const first = render(<ReviewHost {...props} sessionKey="claude/w/a" io={x} send={send} sendTarget="chat" drafts={store} />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    write("notes.md", 1, "first", 3);
    fireEvent.click(screen.getByRole("button", { name: "Send to agent (1)" }));
    expect(send).toHaveBeenCalledTimes(1);
    first.unmount();
    render(<ReviewHost {...props} sessionKey="claude/w/a" io={x} send={send} sendTarget="chat" drafts={store} />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    const button = screen.getByRole("button", { name: /Sending/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(send).toHaveBeenCalledTimes(1);
    const box = screen.getByLabelText("Edit comment on notes.md line 1") as HTMLInputElement;
    expect(box.readOnly).toBe(true);
    fireEvent.change(box, { target: { value: "edited during the wait" } });
    expect(store.list("claude/w/a", undefined)[0].text).toBe("first");
    write("notes.md", 1, "second", 3);
    await act(async () => done());
    await waitFor(() => expect(store.list("claude/w/a", undefined).map((d) => d.text)).toEqual(["second"]));
    expect((screen.getByRole("button", { name: "Send to agent (1)" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("without a way to send, a comment cannot be written", async () => {
    render(<ReviewHost {...props} sessionKey="claude/w/s" io={io()} />);
    await waitFor(() => expect(screen.getAllByText("Comment").length).toBeGreaterThan(0));
    expect((screen.getAllByText("Comment")[0].closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("ReviewHost: compare base (3.2) and re-read on focus (3.3)", () => {
  const io = (bases?: string[]) => ({
    sessionReview: vi.fn(async (_k: string, _s: string, _since?: string, _repo?: string, base?: string): Promise<ReviewJson> => ({ files: FILES, shared: [], base: null, baseRef: base ?? "origin/main", note: null, omitted: 0, fingerprint: "fp1", ...(bases ? { bases } : {}) }) as ReviewJson),
    reviewAct: vi.fn(async () => ""),
    reviewUndo: vi.fn(async () => ""),
    reviewCommit: vi.fn(async () => ""),
  });
  const props = { sessionKey: "claude/w/s", title: "t", toast: vi.fn(), askMessage: vi.fn(), createPr: vi.fn() };

  it("Branch vs main reads against the picked base, names it, and goes back to the default on a scope change", async () => {
    const x = io(["origin/main", "main"]);
    render(<ReviewHost {...props} running={false} io={x} />);
    await waitFor(() => expect(x.sessionReview).toHaveBeenCalledWith("claude/w/s", "uncommitted"));
    expect(screen.queryByLabelText("Compare with")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Branch vs main" }));
    await waitFor(() => expect(screen.getByLabelText("Compare with")).toBeTruthy());
    expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree");
    fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "main" } });
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree", undefined, undefined, "main"));
    await waitFor(() => expect(screen.getByText("Compared with main")).toBeTruthy());
    fireEvent.click(screen.getByRole("radio", { name: "Staged" }));
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "staged"));
    fireEvent.click(screen.getByRole("radio", { name: "Branch vs main" }));
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree"));
    await waitFor(() => expect((screen.getByLabelText("Compare with") as HTMLSelectElement).value).toBe("origin/main"));
  });

  it("the CLI's default base is sent as no base; without a main line every pick, the first candidate too, goes as --base", async () => {
    const withDefault = (baseDefault: string | null) => ({
      ...io(["origin/main", "main"]),
      sessionReview: vi.fn(async (_k: string, _s: string, _since?: string, _repo?: string, base?: string): Promise<ReviewJson> => ({ files: FILES, shared: [], base: null, baseRef: base ?? baseDefault, note: null, omitted: 0, fingerprint: "fp1", bases: ["origin/main", "main"], baseDefault }) as ReviewJson),
    });
    const x = withDefault("main");
    const { unmount } = render(<ReviewHost {...props} running={false} io={x} />);
    await waitFor(() => expect(x.sessionReview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("radio", { name: "Branch vs main" }));
    await waitFor(() => expect((screen.getByLabelText("Compare with") as HTMLSelectElement).value).toBe("main"));
    fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "origin/main" } });
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree", undefined, undefined, "origin/main"));
    fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "main" } });
    await waitFor(() => expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree"));
    unmount();
    const y = withDefault(null);
    render(<ReviewHost {...props} running={false} io={y} />);
    await waitFor(() => expect(y.sessionReview).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("radio", { name: "Branch vs main" }));
    await waitFor(() => expect((screen.getByLabelText("Compare with") as HTMLSelectElement).value).toBe(""));
    fireEvent.change(screen.getByLabelText("Compare with"), { target: { value: "origin/main" } });
    await waitFor(() => expect(y.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "worktree", undefined, undefined, "origin/main"));
  });

  it("an idle review re-reads once when the window regains focus, with its fingerprint", async () => {
    const x = io();
    render(<ReviewHost {...props} running={false} io={x} />);
    await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByRole("treeitem").length).toBe(FILES.length));
    x.sessionReview.mockResolvedValue({ unchanged: true, fingerprint: "fp1" });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(x.sessionReview).toHaveBeenCalledTimes(2));
    expect(x.sessionReview).toHaveBeenLastCalledWith("claude/w/s", "uncommitted", "fp1");
    expect(screen.getAllByRole("treeitem")).toHaveLength(FILES.length);
  });

  it("a page that becomes visible re-reads too; while a turn runs focus adds no read of its own", async () => {
    const idle = io();
    const { unmount } = render(<ReviewHost {...props} running={false} io={idle} />);
    await waitFor(() => expect(idle.sessionReview).toHaveBeenCalledTimes(1));
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(idle.sessionReview).toHaveBeenCalledTimes(2));
    unmount();
    const busy = io();
    render(<ReviewHost {...props} running io={busy} />);
    await waitFor(() => expect(busy.sessionReview).toHaveBeenCalledTimes(1));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(busy.sessionReview).toHaveBeenCalledTimes(1);
  });
});
