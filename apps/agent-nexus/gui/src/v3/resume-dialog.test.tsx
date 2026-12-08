import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ResumeDialogHost, resumeArgs, resumeLabel } from "./resume-dialog.js";
import type { ResumePreflight } from "../ipc.js";

afterEach(cleanup);

const pf = (over: Partial<ResumePreflight> = {}): ResumePreflight => ({
  key: "claude/work/s-1",
  checks: [
    { ok: true, text: "its folder /r/app exists" },
    { ok: false, text: "the main checkout has uncommitted changes" },
  ],
  target: "new_worktree",
  suggestion: "Resume in a new worktree so your changes stay untouched.",
  cwd: "/r/app",
  commandLines: ["git -C /r/app worktree add ../app-resume", "agent-nexus run work -- --resume s-1"],
  ...over,
});

function setup(over: { key?: string; read?: ReturnType<typeof vi.fn>; accounts?: { name: string }[] } = {}) {
  const read = over.read ?? vi.fn(async () => pf());
  const run = vi.fn();
  const onClose = vi.fn();
  render(<ResumeDialogHost sessionKey={over.key ?? "claude/work/s-1"} accounts={over.accounts ?? [{ name: "home" }, { name: "side" }]} read={read as never} run={run} onClose={onClose} />);
  return { read, run, onClose };
}

describe("Resume dialog", () => {
  it("shows the checks, the suggestion, the folder and the command preview", async () => {
    setup();
    expect(await screen.findByText("its folder /r/app exists")).toBeTruthy();
    expect(screen.getByText("the main checkout has uncommitted changes")).toBeTruthy();
    expect(document.querySelectorAll('[data-check="ok"]').length).toBe(1);
    expect(document.querySelectorAll('[data-check="warn"]').length).toBe(1);
    expect(screen.getByText("Resume in a new worktree so your changes stay untouched.")).toBeTruthy();
    expect(document.querySelector("[data-resume-command]")?.textContent).toBe("git -C /r/app worktree add ../app-resume\nagent-nexus run work -- --resume s-1");
    expect(screen.getByRole("button", { name: "Copy the command" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume in a new worktree" })).toBeTruthy();
  });

  it("reads the preflight again for each way, with the right arguments", async () => {
    const { read } = setup();
    await screen.findByText("its folder /r/app exists");
    expect(read).toHaveBeenLastCalledWith("claude/work/s-1", "continue", undefined);
    fireEvent.click(screen.getByRole("radio", { name: "Fork" }));
    await waitFor(() => expect(read).toHaveBeenLastCalledWith("claude/work/s-1", "fork", undefined));
    fireEvent.click(screen.getByRole("radio", { name: "New with brief" }));
    await waitFor(() => expect(read).toHaveBeenLastCalledWith("claude/work/s-1", "brief", undefined));
  });

  it("another account waits for the account, then passes it as --to", async () => {
    const { read, run } = setup();
    await screen.findByText("its folder /r/app exists");
    read.mockClear();
    fireEvent.click(screen.getByRole("radio", { name: "Other account" }));
    expect(read).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Resume on" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Account" }), { target: { value: "home" } });
    await waitFor(() => expect(read).toHaveBeenLastCalledWith("claude/work/s-1", "account", "home"));
    fireEvent.click(await screen.findByRole("button", { name: "Resume on home" }));
    expect(run).toHaveBeenCalledWith(["sessions", "resume", "claude/work/s-1", "--how", "account", "--to", "home", "--expect-target", "new_worktree", "--yes"]);
  });

  it("a Codex session offers only Continue", async () => {
    setup({ key: "codex/work/s-1", read: vi.fn(async () => pf({ checks: [], target: null, suggestion: "", commandLines: ["agent-nexus run work --provider codex -- resume s-1"] })) });
    await screen.findByRole("button", { name: "Resume" });
    expect(screen.getByRole("radio", { name: "Continue" }).getAttribute("aria-disabled")).toBeNull();
    for (const n of ["Fork", "Other account", "New with brief"]) {
      const r = screen.getByRole("radio", { name: n });
      expect(r.getAttribute("aria-disabled")).toBe("true");
      expect(r.getAttribute("title")).toContain("Codex session resumes as it is");
    }
  });

  it("the primary opens the terminal with the matching arguments; nothing runs before", async () => {
    const { run } = setup();
    const primary = await screen.findByRole("button", { name: "Resume in a new worktree" });
    expect(run).not.toHaveBeenCalled();
    fireEvent.click(primary);
    // The plan the window showed is what the terminal may run: a changed one is refused by the CLI.
    expect(run).toHaveBeenCalledWith(["sessions", "resume", "claude/work/s-1", "--expect-target", "new_worktree", "--yes"]);
  });

  it("a Codex session has no plan to pin: the old arguments, byte for byte", async () => {
    const { run } = setup({ key: "codex/work/s-1", read: vi.fn(async () => pf({ checks: [], target: null, suggestion: "", commandLines: ["x"] })) });
    fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
    expect(run).toHaveBeenCalledWith(["sessions", "resume", "codex/work/s-1", "--yes"]);
  });

  it("a check with a known id is said in the app's language, an unknown one keeps the CLI's words", async () => {
    setup({
      read: vi.fn(async () =>
        pf({
          checks: [
            { ok: true, text: "Folder /r/app exists", id: "folder.exists", params: { cwd: "/r/app" } },
            { ok: true, text: "Account work ready (40% of its tightest window used)", id: "account.readyPct", params: { account: "work", pct: 40 } },
            { ok: false, text: "Something the CLI added later", id: "future.thing" },
          ],
        }),
      ),
    });
    expect(await screen.findByText("The folder /r/app exists")).toBeTruthy();
    expect(screen.getByText("Account work is ready (40% of its tightest window used)")).toBeTruthy();
    expect(screen.getByText("Something the CLI added later")).toBeTruthy();
    expect(screen.queryByText("Folder /r/app exists")).toBeNull();
  });

  it("a fork opens the terminal with --how fork", async () => {
    const { run } = setup();
    await screen.findByText("its folder /r/app exists");
    fireEvent.click(screen.getByRole("radio", { name: "Fork" }));
    fireEvent.click(await screen.findByRole("button", { name: "Fork the session" }));
    expect(run).toHaveBeenCalledWith(["sessions", "resume", "claude/work/s-1", "--how", "fork", "--expect-target", "new_worktree", "--yes"]);
  });

  it("a refusal of the preflight is shown, and the primary stays off", async () => {
    setup({ read: vi.fn(async () => Promise.reject(new Error("no Claude session s-1 with a transcript"))) });
    expect((await screen.findByRole("alert")).textContent).toContain("no Claude session s-1 with a transcript");
    expect((screen.getByRole("button", { name: "Resume" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("Cancel closes and runs nothing", async () => {
    const { run, onClose } = setup();
    await screen.findByText("its folder /r/app exists");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("labels the outcome and builds the terminal arguments", () => {
    expect(resumeLabel("continue", "same_cwd")).toBe("Resume in its folder");
    expect(resumeLabel("continue", "worktree")).toBe("Resume in its worktree");
    expect(resumeLabel("brief", null)).toBe("Start a new session with the brief");
    expect(resumeArgs("k/a/b", "continue")).toEqual(["sessions", "resume", "k/a/b", "--yes"]);
    expect(resumeArgs("k/a/b", "brief")).toEqual(["sessions", "resume", "k/a/b", "--how", "brief", "--yes"]);
    expect(resumeArgs("k/a/b", "continue", undefined, "worktree")).toEqual(["sessions", "resume", "k/a/b", "--expect-target", "worktree", "--yes"]);
    expect(resumeArgs("k/a/b", "account", "home", "same_cwd")).toEqual(["sessions", "resume", "k/a/b", "--how", "account", "--to", "home", "--expect-target", "same_cwd", "--yes"]);
  });
});
