/** `sign-in-request take --json` and `sign-in-request finish <id> <outcome>`: the app's half of a sign-in `login` handed to it. */

import { die } from "../profiles.js";
import { type SignInOutcome, finishRequest, noteAppAlive, takeOpenRequests } from "../sign-in-requests.js";

const USAGE = "usage: agent-nexus sign-in-request take --json  |  agent-nexus sign-in-request finish <id> verified|wrong-account|unfinished|cancelled|error";

export function cmdSignInRequest(sub: string | undefined, rest: string[], flags: Record<string, string | boolean>): void {
  if (sub === "take") {
    if (!flags.json) die(USAGE);
    noteAppAlive();
    return void console.log(JSON.stringify(takeOpenRequests().map(({ id, provider, name }) => ({ id, provider, name }))));
  }
  if (sub === "finish") {
    const [id, outcome] = rest;
    if (!id || !outcome) die(USAGE);
    if (!finishRequest(id, outcome as SignInOutcome)) die(`no taken sign-in request ${id} (or an unknown outcome: ${outcome})`);
    return;
  }
  die(USAGE);
}
