import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { setLangForTests } from "../../../i18n/index.js";
import { AcRoot } from "../../../ui/AcRoot.js";
import { emptyViewModel } from "../../../vm/load.js";
import { ASProvider } from "../../../vm/store.js";
import type { ClaudeSettingsStatus } from "../../../claude-settings.js";

const ipcMock = vi.hoisted(() => ({
  claudeSettings: vi.fn(),
  setClaudeSetting: vi.fn(async () => {}),
  setClaudeRules: vi.fn(async () => {}),
  syncClaudeSettings: vi.fn(async () => {}),
  followStatus: vi.fn(),
  followSyncNow: vi.fn(async () => ({ ran: true, confirmNew: false, targets: [] })),
  setFollowConfirm: vi.fn(async () => {}),
  followApprove: vi.fn(async () => {}),
  getPromptSuggestions: vi.fn(async () => true),
  setPromptSuggestions: vi.fn(async () => {}),
}));
vi.mock("../../../ipc.js", async (orig) => ({ ...(await orig<typeof import("../../../ipc.js")>()), ...ipcMock }));

import { ClaudeSettings, FollowCard, SuggestionsCard } from "./claude.js";

const status = (over: Partial<ClaudeSettingsStatus> = {}): ClaudeSettingsStatus => ({
  file: "/Users/me/.claude/settings.json",
  exists: true,
  valid: true,
  settings: {
    env: { DISABLE_AUTOUPDATER: "1" },
    permissions: { allow: ["Bash(git *)", "Bash(ls *)", "Bash(make *)"], defaultMode: "auto" },
    model: "opus[1m]",
    enabledPlugins: { "lsp@market": true },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "a" }, { type: "command", command: "b" }] }] },
    theme: "dark",
  },
  withheld: [],
  profiles: [
    { name: "work", state: "in-sync", extras: [] },
    { name: "side", state: "pending", extras: ["permissions.allow (+2)"] },
  ],
  ...over,
});

function mount() {
  return render(
    <AcRoot>
      <ASProvider initial={emptyViewModel()} actions={() => ({})}>
        <ClaudeSettings />
      </ASProvider>
    </AcRoot>,
  );
}

beforeEach(() => {
  setLangForTests("en");
  ipcMock.claudeSettings.mockResolvedValue(status());
  ipcMock.followStatus.mockRejectedValue(new Error("no CLI"));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings › Claude Code", () => {
  it("shows the file, the accounts not yet up to date, and only Behaviour open", async () => {
    mount();
    expect(await screen.findByText("/Users/me/.claude/settings.json")).toBeTruthy();
    expect(screen.getByText("1 account not up to date")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Behaviour/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: /Allowed commands/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Bash(git *)")).toBeNull();
  });

  it("a switch writes the env value for every account and reloads", async () => {
    mount();
    const sw = await screen.findByRole("switch", { name: "No feedback survey" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("switch", { name: "No automatic updates" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() => expect(ipcMock.setClaudeSetting).toHaveBeenCalledWith(["env", "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY"], "1"));
    await waitFor(() => expect(ipcMock.claudeSettings).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("switch", { name: "No automatic updates" }));
    await waitFor(() => expect(ipcMock.setClaudeSetting).toHaveBeenCalledWith(["env", "DISABLE_AUTOUPDATER"], undefined));
  });

  it("commands: catalog groups with checkboxes, the file's own rules in their own group, a group toggle sends each missing rule", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Allowed commands/ }));
    const git = screen.getByRole("checkbox", { name: "Bash(git *)" }) as HTMLInputElement;
    expect(git.checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Bash(make *)" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Your other rules")).toBeTruthy();
    fireEvent.click(git);
    await waitFor(() => expect(ipcMock.setClaudeRules).toHaveBeenCalledWith("allow", ["Bash(git *)"], false));
    const php = screen.getByText("PHP").closest("div")!.parentElement!;
    fireEvent.click(within(php).getByRole("button", { name: "All" }));
    await waitFor(() => expect(ipcMock.setClaudeRules).toHaveBeenCalledWith("allow", ["Bash(composer *)", "Bash(php artisan *)", "Bash(phpstan *)", "Bash(rector *)", "Bash(ecs *)"], true));
    expect(ipcMock.setClaudeRules).toHaveBeenCalledTimes(2);
  });

  it("a plugin id with dots is sent as one key", async () => {
    ipcMock.claudeSettings.mockResolvedValue(status({ settings: { enabledPlugins: { "lsp@acme.tools": true } } }));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Plugins/ }));
    fireEvent.click(screen.getByRole("switch", { name: "lsp@acme.tools" }));
    await waitFor(() => expect(ipcMock.setClaudeSetting).toHaveBeenCalledWith(["enabledPlugins", "lsp@acme.tools"], false));
  });

  it("while a change is saved, rule checkboxes are locked, so two quick clicks cannot race", async () => {
    let release!: () => void;
    ipcMock.setClaudeRules.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Allowed commands/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Bash(git *)" }));
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Bash(ls *)" }) as HTMLInputElement).disabled).toBe(true));
    fireEvent.click(screen.getByRole("checkbox", { name: "Bash(ls *)" }));
    expect(ipcMock.setClaudeRules).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect((screen.getByRole("checkbox", { name: "Bash(ls *)" }) as HTMLInputElement).disabled).toBe(false));
  });

  it("adds a typed rule only when it has the rule shape", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Allowed commands/ }));
    const field = screen.getByRole("textbox", { name: "Add rule" });
    const add = screen.getByRole("button", { name: "Add rule" });
    fireEvent.change(field, { target: { value: "not a rule" } });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: "Bash(cargo *)" } });
    fireEvent.click(add);
    await waitFor(() => expect(ipcMock.setClaudeRules).toHaveBeenCalledWith("allow", ["Bash(cargo *)"], true));
  });

  it("a broad rule in the add field is still accepted, with a warning that names what it allows (arena 2026-12-12)", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Allowed commands/ }));
    const field = screen.getByRole("textbox", { name: "Add rule" });
    const add = screen.getByRole("button", { name: "Add rule" }) as HTMLButtonElement;
    fireEvent.change(field, { target: { value: "Bash(make *)" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.change(field, { target: { value: "Bash(*)" } });
    expect(screen.getByRole("alert").textContent).toContain("Bash(*) lets Claude run any shell command without asking you first, unless an ask or deny rule covers it.");
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(ipcMock.setClaudeRules).toHaveBeenCalledWith("allow", ["Bash(*)"], true));
  });

  it("a broad rule already in the file is named with what it allows, and the section summary says so", async () => {
    ipcMock.claudeSettings.mockResolvedValue(status({ settings: { permissions: { allow: ["Bash(git *)", "Edit", "mcp__github"] } } }));
    mount();
    expect(await screen.findByText(/2 broad/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Allowed commands/ }));
    const note = screen.getByRole("status");
    expect(note.textContent).toContain("Edit lets Claude change any file without asking you first, unless an ask or deny rule covers it.");
    expect(note.textContent).toContain("mcp__github lets Claude use every part of mcp__github without asking you first, unless an ask or deny rule covers it.");
    expect(note.textContent).not.toContain("Bash(git");
  });

  it("a rule named like an inherited Object property does not break the screen", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Allowed commands/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Add rule" }), { target: { value: "constructor" } });
    expect(screen.getByRole("alert").textContent).toContain("constructor lets Claude use every part of constructor without asking you first, unless an ask or deny rule covers it.");
    fireEvent.change(screen.getByRole("textbox", { name: "Add rule" }), { target: { value: "WebSearch" } });
    expect(screen.getByRole("alert").textContent).toContain("WebSearch lets Claude search the web without asking you first, unless an ask or deny rule covers it.");
    fireEvent.change(screen.getByRole("textbox", { name: "Add rule" }), { target: { value: "Edit(**)" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the warning reads in German when the window is German", async () => {
    setLangForTests("de");
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Erlaubte Befehle/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Regel hinzufügen" }), { target: { value: "Bash(*)" } });
    expect(screen.getByRole("alert").textContent).toContain("Bash(*) erlaubt Claude, jeden Shell-Befehl auszuführen, ohne dich vorher zu fragen – es sei denn, eine Nachfrage- oder Verbotsregel greift.");
  });

  it("the filter opens every matching section and hides the rest", async () => {
    mount();
    await screen.findByText("/Users/me/.claude/settings.json");
    fireEvent.change(screen.getByRole("textbox", { name: "Filter settings and commands" }), { target: { value: "gh pr" } });
    expect(screen.getByRole("checkbox", { name: "Bash(gh pr view*)" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Bash(ls *)" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Behaviour/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Plugins/ })).toBeNull();
  });

  it("accounts list each account's state and own values; hooks and other values are read-only", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Accounts/ }));
    expect(screen.getByText("applied at next start")).toBeTruthy();
    expect(screen.getByText("own: permissions.allow (+2)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Hooks/ }));
    expect(screen.getByText("2 commands")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /More in the file/ }));
    expect(screen.getByText("theme")).toBeTruthy();
  });

  it("Apply now runs the sync; an unreadable CLI shows why instead of an empty page", async () => {
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Apply now/ }));
    await waitFor(() => expect(ipcMock.syncClaudeSettings).toHaveBeenCalledTimes(1));
    cleanup();
    ipcMock.claudeSettings.mockRejectedValue(new Error("unknown command"));
    mount();
    expect(await screen.findByText(/could not be read/)).toBeTruthy();
  });
});

describe("Settings › Claude Code › updates for every account", () => {
  const follow = (over: Partial<import("../../../ipc.js").FollowStatus> = {}) => ({
    ran: true,
    confirmNew: false,
    targets: [
      { key: "claude/work", source: "default", state: "applied" as const, detail: "in step" },
      { key: "claude-desktop/work", source: "default", state: "pending-app-running" as const, detail: "Claude Desktop is open on this profile" },
    ],
    ...over,
  });
  const mountCard = () =>
    render(
      <AcRoot>
        <ASProvider initial={emptyViewModel()} actions={() => ({})}>
          <FollowCard />
        </ASProvider>
      </AcRoot>,
    );

  it("applies automatically by default and names an account that waits for its app", async () => {
    ipcMock.followStatus.mockResolvedValue(follow());
    mountCard();
    const sw = await screen.findByRole("switch", { name: "Ask before new plugins and extensions" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("1 account not up to date")).toBeTruthy();
    expect(screen.getByText(/Claude Desktop is open on this profile/)).toBeTruthy();
  });

  it("the switch turns the confirmation on and reloads", async () => {
    ipcMock.followStatus.mockResolvedValueOnce(follow()).mockResolvedValue(follow({ confirmNew: true }));
    mountCard();
    fireEvent.click(await screen.findByRole("switch", { name: "Ask before new plugins and extensions" }));
    await waitFor(() => expect(ipcMock.setFollowConfirm).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Ask before new plugins and extensions" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("what waits for approval can be approved", async () => {
    ipcMock.followStatus.mockResolvedValue(follow({ confirmNew: true, targets: [{ key: "claude/work", source: "default", state: "pending-approval", detail: "waiting for approval: plugin:x@m" }] }));
    mountCard();
    fireEvent.click(await screen.findByRole("button", { name: /Approve/ }));
    await waitFor(() => expect(ipcMock.followApprove).toHaveBeenCalled());
  });

  it("shows nothing when the CLI cannot report", async () => {
    mountCard();
    await waitFor(() => expect(ipcMock.followStatus).toHaveBeenCalled());
    expect(screen.queryByRole("switch", { name: "Ask before new plugins and extensions" })).toBeNull();
  });
});

describe("Settings › Claude Code › suggest the next prompt (prompt-suggestions)", () => {
  const mountCard = () =>
    render(
      <AcRoot>
        <ASProvider initial={emptyViewModel()} actions={() => ({})}>
          <SuggestionsCard />
        </ASProvider>
      </AcRoot>,
    );
  it("reads the switch from the CLI and turns it off there", async () => {
    mountCard();
    const sw = await screen.findByRole("switch", { name: "Suggest the next prompt in chats" });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(sw);
    await waitFor(() => expect(ipcMock.setPromptSuggestions).toHaveBeenCalledWith(false));
  });
});
