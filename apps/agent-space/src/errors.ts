/** Exit codes of the CLI (docs/contracts/space-items.md § Exit codes). */
export const EXIT = { ok: 0, findings: 1, notFound: 1, usage: 2, refused: 2, concurrent: 3, guard: 4 } as const;

/** An error the CLI turns into a message and an exit code; `detail` goes into the JSON answer. */
export class SpaceError extends Error {
  constructor(
    readonly exit: number,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "SpaceError";
  }
}

export const usage = (message: string): SpaceError => new SpaceError(EXIT.usage, message);
export const refused = (message: string): SpaceError => new SpaceError(EXIT.refused, message);
export const notFound = (message: string): SpaceError => new SpaceError(EXIT.notFound, message);
