import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests, t } from "../i18n/index.js";
import { OwnerQuestionsSection } from "./owner-questions.js";
import type { OwnerQuestions } from "../ipc.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const report = (over: Partial<OwnerQuestions> = {}): OwnerQuestions => ({
  count: 2,
  repos: [
    {
      repo: "/r/app",
      name: "app",
      questions: [
        { id: "OQ-54", title: "Where a logging-route answer lives", trees: [{ path: "/r/app", branch: "main" }] },
        { id: "OQ-7", title: "Rename the slot?", trees: [{ path: "/r/app", branch: "main" }, { path: "/r/app-wt", branch: "feat/x" }] },
      ],
      unreadable: [],
    },
  ],
  ...over,
});

describe("Owner questions in Needs you", () => {
  it("shows the heading with its count and one row per question", () => {
    render(<OwnerQuestionsSection report={report()} onOpen={vi.fn()} />);
    expect(screen.getByText(t("ownerQuestions.title"))).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("OQ-54")).toBeTruthy();
    expect(screen.getByText("Where a logging-route answer lives")).toBeTruthy();
    expect(screen.getByText("OQ-7")).toBeTruthy();
    expect(screen.getByText("app · main")).toBeTruthy();
    expect(screen.getByText("app · main, feat/x")).toBeTruthy();
  });

  it("one tree: one button opens it with the path and the id", () => {
    const onOpen = vi.fn();
    render(<OwnerQuestionsSection report={report()} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: t("ownerQuestions.openIn", { id: "OQ-54", branch: "main" }) }));
    expect(onOpen).toHaveBeenCalledWith("/r/app", "OQ-54");
  });

  it("several trees: a choice per tree", () => {
    const onOpen = vi.fn();
    render(<OwnerQuestionsSection report={report()} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: t("ownerQuestions.openIn", { id: "OQ-7", branch: "feat/x" }) }));
    expect(onOpen).toHaveBeenCalledWith("/r/app-wt", "OQ-7");
  });

  it("a file that could not be read is one neutral row, not an empty list", () => {
    const r = report({ count: 0, repos: [{ repo: "/r/app", name: "app", questions: [], unreadable: [{ path: "/r/app", branch: "feat/x", reason: "too-large" }] }] });
    render(<OwnerQuestionsSection report={r} onOpen={vi.fn()} />);
    expect(screen.getByText(t("ownerQuestions.unreadable", { repo: "app", branch: "feat/x" }))).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("a repository that could not be listed is one neutral row", () => {
    const r = report({ count: 0, repos: [{ repo: "/r/app", name: "app", questions: [], unreadable: [], error: "git-failed" }] });
    render(<OwnerQuestionsSection report={r} onOpen={vi.fn()} />);
    expect(screen.getByText(t("ownerQuestions.repoError", { repo: "app" }))).toBeTruthy();
  });

  it("one repository's error leaves the others' questions", () => {
    const r = report();
    r.repos.push({ repo: "/r/bad", name: "bad", questions: [], unreadable: [], error: "missing" });
    render(<OwnerQuestionsSection report={r} onOpen={vi.fn()} />);
    expect(screen.getByText("OQ-54")).toBeTruthy();
    expect(screen.getByText(t("ownerQuestions.repoError", { repo: "bad" }))).toBeTruthy();
  });

  it("renders nothing when there is nothing", () => {
    for (const rep of [null, undefined, { count: 0, repos: [] }]) {
      const { container } = render(<OwnerQuestionsSection report={rep} onOpen={vi.fn()} />);
      expect(container.textContent).toBe("");
      cleanup();
    }
  });

  it("has no dismiss, snooze or badge", () => {
    render(<OwnerQuestionsSection report={report()} onOpen={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /dismiss|snooze|later|verwerfen|später/i })).toBeNull();
  });

  it("speaks German", () => {
    setLangForTests("de");
    render(<OwnerQuestionsSection report={report()} onOpen={vi.fn()} />);
    expect(t("ownerQuestions.title")).not.toBe("Owner questions");
    expect(screen.getByText(t("ownerQuestions.title"))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("ownerQuestions.openIn", { id: "OQ-54", branch: "main" }) })).toBeTruthy();
  });

  it("shows a title as plain text, never as markup", () => {
    const r = report();
    r.repos[0]!.questions[0]!.title = "<img src=x onerror=alert(1)> **bold**";
    const { container } = render(<OwnerQuestionsSection report={r} onOpen={vi.fn()} />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)> **bold**")).toBeTruthy();
  });
});
