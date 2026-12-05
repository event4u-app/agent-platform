/** The Ship sheet's "Suggest" (road-to-a-tree-of-its-own-and-one-step-to-ship 3.5, OT2 = 3): one turn
 *  sent to the session's own agent through the paths the app already types with (its chat, or the
 *  window Agent Nexus hosts), then its answer read back from the session's timeline. The sheet says
 *  before it runs that this costs one turn on the session's account. */
import type { AsEvent } from "../timeline.js";

export interface ShipSuggestion {
  message: string;
  title: string;
  body: string;
}

export class SuggestError extends Error {
  constructor(readonly code: "timeout" | "unread") {
    super(code);
  }
}

/** The turn sent to the agent; the tag finds this one turn in the timeline again. Not app copy: it is a prompt. */
export function suggestPrompt(tag: string): string {
  return [
    `[${tag}] Suggest a commit message and pull request text for the uncommitted changes in this session.`,
    "Change nothing and run no command. Answer in exactly this form and nothing else:",
    "Message: <one line, imperative>",
    "PR title: <one line>",
    "PR body:",
    "<a few lines>",
  ].join("\n");
}

/** `Message:` / `PR title:` / `PR body:` out of the agent's answer; null when the form is missing. Pure. */
export function parseSuggestion(text: string): ShipSuggestion | null {
  const plain = text.replace(/^```\w*\n?|\n?```$/gm, "");
  const message = /^\s*\**Message:?\**:?\s*(.+)$/im.exec(plain)?.[1]?.trim();
  const title = /^\s*\**PR title:?\**:?\s*(.+)$/im.exec(plain)?.[1]?.trim();
  const body = /^\s*\**PR body:?\**:?\s*\n([\s\S]*)$/im.exec(plain)?.[1]?.trim() ?? "";
  if (!message || !title) return null;
  return { message, title, body };
}

/** The agent's answer to the turn tagged `tag`, once that turn ended: its assistant text after the prompt. Pure. */
export function answerAfter(events: readonly AsEvent[], tag: string): string | null {
  const at = events.findIndex((e) => e.t === "message" && e.role === "user" && e.text.includes(`[${tag}]`));
  if (at < 0) return null;
  const after = events.slice(at + 1);
  const end = after.findIndex((e) => e.t === "turn.end");
  if (end < 0) return null;
  const text = after
    .slice(0, end)
    .filter((e): e is Extract<AsEvent, { t: "message" }> => e.t === "message" && e.role === "assistant")
    .map((e) => e.text)
    .join("\n");
  return text || null;
}

export interface SuggestDeps {
  send: (text: string) => Promise<void> | void;
  read: () => Promise<readonly AsEvent[]>;
  wait?: (ms: number) => Promise<void>;
  now?: () => number;
  tag?: string;
  pollMs?: number;
  timeoutMs?: number;
}

/** Sends the one turn, then reads the timeline until its answer is there or the time is up. */
export async function askSuggestion(d: SuggestDeps): Promise<ShipSuggestion> {
  const tag = d.tag ?? `ship-suggest ${Math.random().toString(36).slice(2, 8)}`;
  const wait = d.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? Date.now;
  const until = now() + (d.timeoutMs ?? 180_000);
  await d.send(suggestPrompt(tag));
  while (now() < until) {
    await wait(d.pollMs ?? 2000);
    const answer = answerAfter(await d.read().catch(() => []), tag);
    if (answer === null) continue;
    const s = parseSuggestion(answer);
    if (!s) throw new SuggestError("unread");
    return s;
  }
  throw new SuggestError("timeout");
}
