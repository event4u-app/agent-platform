/** Exit codes of the CLI (docs/contracts/environment.md § Exit codes). */
export const EXIT = { ok: 0, findings: 1, notFound: 1, usage: 2, refused: 2, concurrent: 3, guard: 4 } as const;

/** An error the CLI turns into a message and an exit code; `detail` goes into the JSON answer. */
export class EnvironmentError extends Error {
  constructor(
    readonly exit: number,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "EnvironmentError";
  }
}

export const usage = (message: string): EnvironmentError => new EnvironmentError(EXIT.usage, message);
export const refused = (message: string, detail: Record<string, unknown> = {}): EnvironmentError => new EnvironmentError(EXIT.refused, message, detail);
export const notFound = (message: string): EnvironmentError => new EnvironmentError(EXIT.notFound, message);
