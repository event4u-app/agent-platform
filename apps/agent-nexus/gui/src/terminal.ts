/**
 * Embedded-terminal wiring: connect a terminal UI (xterm.js) to the Rust pty
 * backend (`term_open`/`term_write`/`term_resize`/`term_close`). Split into a
 * pure controller (`attachTerminal`) over injected deps so the wiring is
 * unit-testable without a real pty or a real xterm instance.
 */

import { Channel, invoke } from "@tauri-apps/api/core";
import { signInSlot, signInStepsNow } from "./sign-in-slot.js";
import { termOp } from "./term-op.js";

export type TermEvent = { kind: "data"; data: string } | { kind: "exit"; code: number | null };

/** The subset of xterm.js the controller needs. */
export interface TerminalLike {
  write(data: string): void;
  onData(cb: (data: string) => void): void;
  readonly rows: number;
  readonly cols: number;
  /** xterm's parser: present on a real terminal, where the sign-in escape is taken out of the stream. */
  readonly parser?: { registerOscHandler(ident: number, cb: (data: string) => boolean | Promise<boolean>): { dispose(): void } };
}

/** The escape `agent-switch login` writes for Agent Switch's sign-in window (src/sign-in-window.ts). */
export const SIGN_IN_OSC = 7771;

export type SignInRequest = { op: "open" | "nav"; url: string; email?: string } | { op: "close" } | { op: "hint"; email: string };

/** `open;<base64 url>` / `nav;<base64 url>` / `hint;<base64 e-mail>` / `close;` → the request, or null for anything else. Pure. */
export function parseSignInEscape(data: string): SignInRequest | null {
  const m = /^(open|nav|hint|close);([A-Za-z0-9+/=]*)$/.exec(data);
  if (!m) return null;
  if (m[1] === "close") return { op: "close" };
  let text: string;
  try {
    text = new TextDecoder().decode(Uint8Array.from(atob(m[2]!), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
  if (!text) return null;
  return m[1] === "hint" ? { op: "hint", email: text } : { op: m[1] as "open" | "nav", url: text };
}

/** Hands a sign-in request to the app's sign-in window (gui/src-tauri/src/signin.rs checks the URL again). */
export function showSignIn(r: SignInRequest): Promise<void> {
  if (r.op === "hint") return Promise.resolve();
  if (r.op === "close") return invoke("signin_window", { op: "close", url: null, email: null, slot: null, auto: null });
  // Inside the dialog when it shows a slot for it; else a window of its own over the app.
  return invoke("signin_window", { op: r.op, url: r.url, email: r.email ?? null, slot: signInSlot(), auto: signInStepsNow() });
}

/** The pty backend the controller drives. */
export interface TermBackend {
  open(args: string[], rows: number, cols: number, onEvent: (e: TermEvent) => void): Promise<number>;
  write(id: number, data: string): Promise<void>;
  resize(id: number, rows: number, cols: number): Promise<void>;
  close(id: number): Promise<void>;
  /** Show a sign-in request; the real backend uses the app's sign-in window. */
  signIn?(r: SignInRequest): Promise<void>;
}

export interface TerminalController {
  resize(rows: number, cols: number): void;
  dispose(): Promise<void>;
}

/**
 * Attach `term` to `backend` running `agent-switch <args>`. Streams pty output
 * into the terminal, forwards keystrokes to the pty, and calls `onExit` when
 * the process ends. A pty that cannot be started (`term_open` rejects) is
 * reported through `onError` — never left as an unhandled rejection. Returns a
 * controller for resize + teardown.
 */
export function attachTerminal(
  term: TerminalLike,
  backend: TermBackend,
  args: string[],
  onExit: (code: number | null) => void,
  onError?: (message: string) => void,
): TerminalController {
  let id: number | null = null;
  let closed = false;
  // A fit can land while term_open runs (the font loads, the box settles): kept, then sent once open.
  // Dropped, the pty stayed at the first size and the agent drew lines wider than the terminal shows.
  const at = { rows: term.rows, cols: term.cols };
  let want: { rows: number; cols: number } | null = null;

  const opened = backend
    .open(args, at.rows, at.cols, (e) => {
      if (e.kind === "data") term.write(e.data);
      else if (!closed) onExit(e.code);
    })
    .then(
      (newId) => {
        id = newId;
        if (want && !closed && (want.rows !== at.rows || want.cols !== at.cols)) void backend.resize(newId, want.rows, want.cols);
        return newId;
      },
      (e: unknown) => {
        if (!closed) onError?.(e instanceof Error ? e.message : String(e));
        return null;
      },
    );

  term.onData((data) => {
    if (id !== null) void backend.write(id, data);
  });
  // The sign-in escape is consumed here and never drawn; a request the window refuses is said in the terminal.
  // The account's address arrives before the page, so the window can fill it in.
  let email: string | undefined;
  const signIn = term.parser?.registerOscHandler(SIGN_IN_OSC, (data) => {
    let r = parseSignInEscape(data);
    if (r?.op === "hint") {
      email = r.email;
      return true;
    }
    if (r?.op === "open" && email) r = { ...r, email };
    if (r)
      void (backend.signIn ?? showSignIn)(r).catch((e: unknown) =>
        term.write(`\r\n[Agent Switch] The sign-in window could not open this page (${e instanceof Error ? e.message : String(e)}). Open the link above yourself.\r\n`),
      );
    return true;
  });

  return {
    resize(rows, cols) {
      if (id !== null) void backend.resize(id, rows, cols);
      else want = { rows, cols };
    },
    async dispose() {
      closed = true;
      signIn?.dispose();
      await opened;
      if (id !== null) await backend.close(id).catch(() => undefined);
    },
  };
}

/** The real backend: a Tauri channel for streamed output + invoke commands. Rust
 *  takes the run as an operation (term-op.ts) and builds the arguments itself. */
export const tauriBackend: TermBackend = {
  async open(args, rows, cols, onEvent) {
    const op = termOp(args);
    const channel = new Channel<TermEvent>();
    channel.onmessage = onEvent;
    return invoke<number>("term_open", { onEvent: channel, op, rows, cols });
  },
  write(id, data) {
    return invoke("term_write", { id, data });
  },
  resize(id, rows, cols) {
    return invoke("term_resize", { id, rows, cols });
  },
  close(id) {
    return invoke("term_close", { id });
  },
};

/** The subset of an xterm.js buffer `bufferText` reads. */
export interface BufferLike {
  readonly length: number;
  getLine(y: number): { readonly isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
}

/**
 * The whole scrollback as plain text (roadmap road-to-a-chat-that-reads-well
 * 3.2): xterm already holds characters without escape codes; a line the
 * terminal wrapped is joined back to the line it continues, trailing blank
 * lines are dropped. Pure.
 */
export function bufferText(buf: BufferLike): string {
  const lines: string[] = [];
  for (let y = 0; y < buf.length; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    if (line.isWrapped && lines.length) lines[lines.length - 1] += line.translateToString(false);
    else lines.push(line.translateToString(false));
  }
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  return lines.map((l) => l.replace(/\s+$/, "")).join("\n");
}
