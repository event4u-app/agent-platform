export type ClipsErrorReason = "bad-blob" | "bad-input" | "bad-setting" | "bad-name" | "exists" | "not-found" | "closed" | "off" | "incomplete" | "secret" | "too-large";

export class ClipsError extends Error {
  constructor(
    readonly reason: ClipsErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "ClipsError";
  }
}

/** Another writer held the database's write lock for the whole wait. */
export class ClipsBusy extends Error {
  readonly reason = "busy" as const;
  constructor() {
    super("another clip writer is busy; nothing was saved, try again");
    this.name = "ClipsBusy";
  }
}
