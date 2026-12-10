/**
 * The board's reader of a match's exchange files (boards-that-show-what-the-run-recorded 2.2): the app command
 * `read_exchange_file`, in the folder the CLI found the run in. A session that moved keeps its runs where it
 * started them, so the run's own `cwd` comes first; the session row's folder stands in when the run does not
 * name one (src/older-cli.ts).
 */

import * as ipc from "../../ipc.js";
import type { ExchangeFileName } from "../board/types.js";

export type BoardExchangeReader = (key: string, run: string, matchId: string, name: ExchangeFileName, cwd?: string) => Promise<string | null>;

/** The reader for one session row; it reads nothing when neither folder is known. */
export function boardExchangeReader(rowCwd: string | undefined, file: typeof ipc.readExchangeFile = ipc.readExchangeFile): BoardExchangeReader {
  return async (_key, run, matchId, name, cwd) => {
    const at = cwd || rowCwd;
    return at ? file(at, run, matchId, name) : null;
  };
}
