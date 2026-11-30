/** Settings › Login mail (owner, 2026-11-29): Mail on this Mac, IMAP and (once shipped) Microsoft/Google sign-in; secrets never on argv. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-shell", () => ({ Command: { create: vi.fn() }, open: vi.fn() }));

import capRaw from "../../src-tauri/capabilities/default.json?raw";
import { Command } from "@tauri-apps/plugin-shell";
import { MAIL_ADD_ARGS, addMailbox, mailAddLine, type MailAddEvent, type MailboxRow, type MailboxSpec } from "../ipc.js";
import { EMPTY_IMAP, IMAP_PROVIDERS, LoginMailView, imapSpec, type LoginMailActions } from "./login-mail.js";

afterEach(cleanup);

const row = (o: Partial<MailboxRow> = {}): MailboxRow => ({ id: "imap-me", kind: "imap", address: "me@firemail.de", signedIn: true, addedAt: "2026-11-29T00:00:00.000Z", host: "imap.firemail.de", port: 993, user: "me@firemail.de", ...o });

function actions(over: Partial<LoginMailActions> = {}): LoginMailActions {
  return {
    add: vi.fn(async (spec: MailboxSpec): Promise<MailAddEvent> => ({ event: "done", mailbox: row({ address: spec.kind === "imap" ? spec.user : "x@y.z" }) })),
    test: vi.fn(async () => ({ ok: true as const })),
    remove: vi.fn(async () => {}),
    openUrl: vi.fn(),
    ...over,
  };
}

describe("mailAddLine — the add as one stdin line", () => {
  it("carries kind, connection and secret; the command line itself is always the same", () => {
    expect(MAIL_ADD_ARGS).toEqual(["mail", "add", "--spec-stdin", "--json"]);
    expect(JSON.parse(mailAddLine({ kind: "imap", preset: "firemail", host: "", port: 993, tls: true, user: " me@firemail.de ", password: "hunter2-SECRET" }))).toEqual({ kind: "imap", preset: "firemail", host: "", port: 993, tls: true, user: "me@firemail.de", password: "hunter2-SECRET" });
    expect(JSON.parse(mailAddLine({ kind: "mail-app" }))).toEqual({ kind: "mail-app" });
    expect(JSON.parse(mailAddLine({ kind: "microsoft" }))).toEqual({ kind: "microsoft" });
    expect(mailAddLine({ kind: "imap", preset: null, host: "h", port: 1, tls: false, user: "u", password: "a\nb" }), "a line break in a secret is escaped, so the line stays one").not.toContain("\n");
  });
});

describe("addMailbox — the app may actually start the sign-in", () => {
  it("spawns under a scope the capability allows to spawn, writes the secret as one line and reads the events", async () => {
    const written: string[] = [];
    let scope = "";
    const handlers: Record<string, (x: never) => void> = {};
    let argv: string[] = [];
    vi.mocked(Command.create).mockImplementation(((name: string, args: string[]) => {
      scope = name;
      argv = args;
      return {
        stdout: { on: (_: string, f: (d: string) => void) => void (handlers.out = f as never) },
        on: (_: string, f: () => void) => void (handlers.close = f as never),
        spawn: async () => {
          setTimeout(() => {
            handlers.out!('{"event":"info","text":"Signing in"}\n{"event":"done","mailbox":{"id":"imap-me"}}\n' as never);
            handlers.close!({ code: 0 } as never);
          });
          return { write: async (s: string) => void written.push(s), pid: 1 };
        },
      };
    }) as never);
    const seen: string[] = [];
    const last = await addMailbox({ kind: "imap", preset: "gmail", host: "", port: 993, tls: true, user: "me@gmail.com", password: "pw" }, (e) => seen.push(e.event));
    expect(last.event).toBe("done");
    expect(seen).toEqual(["info", "done"]);
    expect(written).toHaveLength(1);
    expect(written[0]!.endsWith("\n") && written[0]!.indexOf("\n") === written[0]!.length - 1).toBe(true);
    expect(JSON.parse(written[0]!)).toMatchObject({ kind: "imap", preset: "gmail", user: "me@gmail.com", password: "pw" });
    // The bug of 2026-11-29: the plain `agent-switch` scope may execute but not spawn, so every add was refused.
    const cap = JSON.parse(capRaw);
    const spawn = cap.permissions.find((p: { identifier?: string }) => typeof p === "object" && p.identifier === "shell:allow-spawn");
    const entry = spawn.allow.find((a: { name: string }) => a.name === scope);
    expect(entry, `${scope} may spawn`).toBeTruthy();
    expect(entry.args).toEqual(argv);
    expect(argv.join(" ")).not.toContain("pw");
    expect(cap.permissions).toContain("shell:allow-stdin-write");
  });
});

describe("LoginMailView", () => {
  it("lists each mailbox with its state; Mail on this Mac names Mail's accounts", () => {
    render(
      <LoginMailView
        rows={[row({ id: "mail-app", kind: "mail-app", address: null, host: undefined, port: undefined, user: undefined }), row(), row({ id: "imap-old", address: "old@gmx.de", signedIn: false })]}
        mailApp={{ running: true, accounts: ["m.berg@galawork.de", "me@icloud.com"], error: null }}
        on={actions()}
      />,
    );
    expect(document.querySelector('[data-mailbox="mail-app"]')!.textContent).toContain("Accounts: m.berg@galawork.de, me@icloud.com");
    expect(document.querySelector('[data-mailbox="imap-me"]')!.textContent).toContain("IMAP · me@firemail.de · imap.firemail.de:993");
    expect(document.querySelector('[data-mailbox="imap-old"]')!.textContent).toContain("not signed in");
    expect(screen.queryByRole("button", { name: "Use Mail" }), "Mail on this Mac is set up once").toBeNull();
  });

  it("an empty list says signing in works as always and offers Mail on this Mac first", () => {
    render(<LoginMailView rows={[]} on={actions()} />);
    expect(screen.getByText("No mailbox yet")).toBeTruthy();
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
    expect(buttons[0]).toBe("Use Mail");
  });

  it("Mail on this Mac is one click: the add carries nothing but its kind", async () => {
    const on = actions({ add: vi.fn(async (): Promise<MailAddEvent> => ({ event: "done", mailbox: row({ id: "mail-app", kind: "mail-app", address: null }) })) });
    render(<LoginMailView rows={[]} on={on} />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Use Mail" })));
    expect(on.add).toHaveBeenCalledWith({ kind: "mail-app" }, expect.any(Function));
    expect(screen.getByText(/Mail on this Mac is set up/)).toBeTruthy();
  });

  it("Microsoft and Google sign-in appear only where this build has Agent Switch's own app", () => {
    render(<LoginMailView rows={[]} on={actions()} />);
    expect(screen.queryByText("Sign in with Microsoft")).toBeNull();
    expect(screen.queryByText("Sign in with Google")).toBeNull();
    cleanup();
    render(<LoginMailView rows={[]} apps={{ microsoft: true, google: true }} on={actions()} />);
    expect(screen.getByText("Sign in with Microsoft")).toBeTruthy();
    expect(screen.getByText("Sign in with Google")).toBeTruthy();
  });

  it("an OAuth add opens the provider's page and offers to open it again", async () => {
    let release!: (e: MailAddEvent) => void;
    const on = actions({
      add: vi.fn((_s: MailboxSpec, onEvent: (e: MailAddEvent) => void) => {
        onEvent({ event: "open-url", url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x" });
        return new Promise<MailAddEvent>((r) => (release = r));
      }),
    });
    render(<LoginMailView rows={[]} apps={{ microsoft: true, google: false }} on={on} />);
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: "Sign in…" })[0]!));
    expect(on.openUrl).toHaveBeenCalledWith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?x");
    expect(screen.getByRole("button", { name: "Open it again" })).toBeTruthy();
    await act(async () => release({ event: "done", mailbox: row({ id: "ms-me", kind: "microsoft", address: "me@outlook.com" }) }));
    expect(screen.getByText(/me@outlook\.com is set up/)).toBeTruthy();
  });

  it("test and remove act on that mailbox", async () => {
    const on = actions({ test: vi.fn(async () => ({ ok: false as const, message: "imap.firemail.de refused the sign-in" })) });
    render(<LoginMailView rows={[row()]} on={on} />);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Test" })));
    expect(on.test).toHaveBeenCalledWith("imap-me");
    expect(screen.getByText("imap.firemail.de refused the sign-in")).toBeTruthy();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Remove me@firemail.de" })));
    expect(on.remove).toHaveBeenCalledWith("imap-me");
  });

  it("an IMAP add: a preset needs only address and password; the password is cleared whatever the outcome", async () => {
    const on = actions({ add: vi.fn(async (): Promise<MailAddEvent> => ({ event: "error", message: "imap.gmail.com refused the sign-in" })) });
    render(<LoginMailView rows={[]} on={on} />);
    fireEvent.click(screen.getByRole("button", { name: "Add…" }));
    expect(screen.queryByLabelText("IMAP server"), "a preset knows its server").toBeNull();
    const add = screen.getByRole("button", { name: /Sign in and add/ }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Mail address"), { target: { value: "me@gmail.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "app-pw-SECRET" } });
    expect(add.disabled).toBe(false);
    await act(async () => void fireEvent.click(add));
    expect(on.add).toHaveBeenCalledWith({ kind: "imap", preset: "gmail", host: "", port: 993, tls: true, user: "me@gmail.com", password: "app-pw-SECRET" }, expect.any(Function));
    expect(screen.getByRole("alert").textContent).toContain("refused the sign-in");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });
});

describe("imapSpec", () => {
  it("another server needs server and a valid port; every provider has a hint", () => {
    expect(imapSpec({ ...EMPTY_IMAP, provider: "other", user: "u", password: "p" })).toBeNull();
    expect(imapSpec({ ...EMPTY_IMAP, provider: "other", user: "u", password: "p", host: "imap.x.de", port: "70000" })).toBeNull();
    expect(imapSpec({ ...EMPTY_IMAP, provider: "other", user: "u", password: "p", host: "imap.x.de", port: "143", tls: false })).toEqual({ kind: "imap", preset: null, host: "imap.x.de", port: 143, tls: false, user: "u", password: "p" });
    expect(IMAP_PROVIDERS.every((p) => p.hint.length > 0)).toBe(true);
  });
});
