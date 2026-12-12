import { EXIT } from "../errors.js";
import { osNotifier } from "../notify.js";
import { supervise } from "../supervisor.js";
import type { Ctx } from "./context.js";

/** The detached supervisor; started by up and start, never by hand. */
export async function superviseCommand(c: Ctx): Promise<number> {
  await supervise(c.env, c.deps, { notifier: c.deps.notifier ?? osNotifier(), log: (l) => c.io.err(`agent-environment supervisor: ${l}\n`) });
  return EXIT.ok;
}
