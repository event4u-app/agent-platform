#!/usr/bin/env node
// A sample client of @event4u/agent-sdk, and the only import it has. It lists
// the sessions, holds one, sends a message, prints what the session does until
// the turn ends, denies anything that asks for approval, and closes the chat.
//
//   node packages/agent-sdk/examples/chat-once.mjs <session key> <message>
import { createClient, spawnRunner } from "@event4u/agent-sdk";

/** One turn on `key`: what was printed, and every line the client could not read. */
export async function chatOnce({ runner, key, text, print = () => {} }) {
  const client = createClient({ runner });
  const listed = await client.list();
  if (!listed.ok) return { ok: false, error: listed.error };
  for (const s of listed.value.sessions) print(`${s.key}${s.live ? " (live)" : ""}`);

  const held = client.resume(key);
  if (!held.ok) return { ok: false, error: held.error };
  const session = held.value;
  session.send(text);
  const problems = [];
  let closing = null;
  for await (const r of session.lines()) {
    if (!r.ok) {
      problems.push(`${r.reason}: ${r.errors.join("; ")}`);
      continue;
    }
    const line = r.line;
    if ("bridge" in line) {
      if (line.bridge === "error") print(`! ${line.message}`);
      continue;
    }
    const e = line.event;
    if (e.t === "message" && e.role === "assistant") print(e.text);
    if (e.t === "approval.requested") session.deny(e.id, "the sample client never allows");
    if (e.t === "turn.end" && !closing) closing = session.close();
  }
  const exit = await (closing ?? session.close());
  return { ok: true, key: session.key, exit: exit.code, problems };
}

const main = process.argv[1] && new URL(import.meta.url).pathname === process.argv[1];
if (main) {
  const [key, ...words] = process.argv.slice(2);
  if (!key || !words.length) {
    console.error("usage: chat-once.mjs <session key> <message>");
    process.exit(2);
  }
  const r = await chatOnce({ runner: spawnRunner(), key, text: words.join(" "), print: (s) => console.log(s) });
  if (!r.ok) {
    console.error(r.error.message);
    process.exit(1);
  }
  for (const p of r.problems) console.error(`unread line: ${p}`);
  process.exit(r.exit ?? 1);
}
