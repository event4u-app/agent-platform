/** Exit codes of the CLI (docs/contracts/environment.md § Exit codes). */
export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  refused: 2,
  busy: 3,
  guard: 4,
  engine: 5,
} as const;

/** An error the CLI turns into a message and an exit code; `detail` goes into the JSON answer. */
export class EnvError extends Error {
  constructor(
    readonly exit: number,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "EnvError";
  }
}

export const usage = (message: string): EnvError => new EnvError(EXIT.usage, message);
export const refused = (message: string, detail: Record<string, unknown> = {}): EnvError => new EnvError(EXIT.refused, message, detail);
export const failed = (message: string, detail: Record<string, unknown> = {}): EnvError => new EnvError(EXIT.failed, message, detail);
export const busy = (message: string): EnvError => new EnvError(EXIT.busy, message);
export const engineDown = (message: string): EnvError => new EnvError(EXIT.engine, message);

/** Not found (exit 1): nothing to read where the caller pointed. */
export const notFound = (message: string, detail: Record<string, unknown> = {}): EnvError => new EnvError(EXIT.failed, message, detail);

export const notFoundEnv = (id: string): EnvError => new EnvError(EXIT.failed, `no environment ${id}; agent-environment status lists them`);
