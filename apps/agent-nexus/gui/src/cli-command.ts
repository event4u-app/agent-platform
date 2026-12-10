/**
 * CLI calls through the app's own commands (src-tauri/src/cli.rs), with the
 * part of the shell plugin's `Command` API the GUI uses. Rust runs a call only
 * when src-tauri/cli-allowlist.json lists it for the calling window, and sets
 * the process environment itself.
 */

import { Channel, invoke } from "@tauri-apps/api/core";

export type CliProgram = "agent-nexus" | "agent-config";

export interface CliOutput {
  code: number | null;
  signal: number | null;
  stdout: string;
  stderr: string;
}

type CliEvent =
  | { kind: "stdout"; data: string }
  | { kind: "stderr"; data: string }
  | { kind: "error"; message: string }
  | { kind: "close"; code: number | null; signal: number | null };

class Stream {
  private readonly listeners: ((data: string) => void)[] = [];
  on(_event: "data", cb: (data: string) => void): this {
    this.listeners.push(cb);
    return this;
  }
  emit(data: string): void {
    for (const cb of this.listeners) cb(data);
  }
}

export class CliChild {
  constructor(readonly id: number) {}
  write(data: string): Promise<void> {
    return invoke("cli_write", { id: this.id, data });
  }
  kill(): Promise<void> {
    return invoke("cli_kill", { id: this.id });
  }
  /** Ends the call's stdin, for a call that reads its input to the end. The call runs on and still closes;
   *  it can no longer be written to or killed from here. */
  end(): Promise<void> {
    return invoke("cli_end_input", { id: this.id });
  }
}

export class CliCommand {
  readonly stdout = new Stream();
  readonly stderr = new Stream();
  private readonly closeListeners: ((e: { code: number | null; signal: number | null }) => void)[] = [];
  private readonly errorListeners: ((message: string) => void)[] = [];

  constructor(
    private readonly program: CliProgram,
    private readonly args: string[],
    private readonly options: { cwd?: string } = {},
  ) {}

  on(event: "close", cb: (e: { code: number | null; signal: number | null }) => void): this;
  on(event: "error", cb: (message: string) => void): this;
  on(event: "close" | "error", cb: ((e: { code: number | null; signal: number | null }) => void) | ((message: string) => void)): this {
    if (event === "close") this.closeListeners.push(cb as (e: { code: number | null; signal: number | null }) => void);
    else this.errorListeners.push(cb as (message: string) => void);
    return this;
  }

  execute(): Promise<CliOutput> {
    return invoke<CliOutput>("cli_execute", { program: this.program, args: this.args, cwd: this.options.cwd ?? null });
  }

  async spawn(): Promise<CliChild> {
    const onEvent = new Channel<CliEvent>();
    onEvent.onmessage = (e) => {
      if (e.kind === "stdout") this.stdout.emit(e.data);
      else if (e.kind === "stderr") this.stderr.emit(e.data);
      else if (e.kind === "error") for (const cb of this.errorListeners) cb(e.message);
      else for (const cb of this.closeListeners) cb({ code: e.code, signal: e.signal });
    };
    return new CliChild(await invoke<number>("cli_spawn", { program: this.program, args: this.args, onEvent }));
  }
}

export const Command = {
  create(program: CliProgram, args: readonly string[], options?: { cwd?: string }): CliCommand {
    return new CliCommand(program, [...args], options);
  },
};
