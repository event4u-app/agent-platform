/**
 * A long chat for the canvas (owner, 2026-11-29): many turns of user prompts, tool runs, diffs and replies
 * of every length, ending in a long last reply — to see and test how the chat opens at its end, keeps its
 * place while scrolling, and follows a new message. Deterministic: the same events on every load.
 */
import type { AsEvent } from "../timeline.js";

const PROMPTS = [
  "Look at the event store and tell me where the ingest drops rows.",
  "Fix it, and add a test that would have caught it.",
  "Run the tests.",
  "Why is `projection.rebuild()` so slow on the big fixture? Don't change anything yet, just measure.",
  "OK, batch the writes like you suggested. Keep the public API.",
  "The CI says `ingest.test.ts` is flaky on Windows. Can you see why?",
  "Rename `Store.put` to `Store.append` everywhere, including the docs.",
  "Explain the retry policy in two sentences for the README.",
  "Make the error messages name the file and line they came from.",
  "Is there a quicker way to read the last 200 events than reading the whole log?",
  "Add a `--since` flag to `events tail`.",
  "Check that the migration runs twice without harm.",
];

const SHORT = [
  "Done.",
  "All 214 tests pass.",
  "Renamed in 14 files; the docs now say `append`.",
  "Yes: the log keeps an index every 4,096 events, so reading the tail is one seek plus a short scan.",
];

const MEDIUM = [
  "The ingest drops a row when two events share a timestamp **and** arrive in the same batch: `dedupe()` keys on `(source, at)` instead of the event id, so the second one looks like a repeat.\n\nI changed the key to the id and added `ingest keeps two events with the same timestamp`, which fails on the old code.",
  "Measured on the 120k-event fixture:\n\n- reading: 0.4 s\n- folding: 0.9 s\n- **writing the projection: 6.8 s** — one `INSERT` per row, each in its own transaction\n\nBatching the writes in one transaction per 1,000 rows should bring the whole rebuild under 2 s.",
  "The test writes to a temp folder and checks the file right after; on Windows the antivirus holds the file for a moment, so the read sometimes sees it empty. I made the test wait for the write's promise instead of polling the file.",
  "Every error now starts with `path:line`:\n\n```text\nevents/2026-11.log:4812: bad JSON — Unexpected token } in JSON at position 87\n```\n\nThe line is counted while reading, so it costs nothing extra.",
];

const LAST = `Here is where things stand after this session.

## What changed

1. **Ingest** keeps events that share a timestamp. The dedupe key is the event id now, not \`(source, at)\`.
2. **Projection rebuild** writes in batches of 1,000 rows in one transaction: 6.8 s → 1.6 s on the big fixture.
3. **\`Store.put\` → \`Store.append\`** in 14 files and the docs. The old name stays as a deprecated alias for one release.
4. **Errors** name the file and line they came from.
5. **\`events tail --since <time>\`** reads from the nearest index entry instead of the start of the log.

## Tests

| Suite | Before | After |
| --- | --- | --- |
| unit | 198 | 214 |
| ingest (Windows) | flaky | stable in 50 runs |
| migration twice | — | passes |

## Not done

- The retry policy for the README is drafted in the PR description; you may want to shorten it.
- \`events tail --since\` takes ISO times only; "10m ago" would need a small parser.

\`\`\`bash
npm test            # 214 passed
npx tsx bin/events tail --since 2026-11-29T06:00Z
\`\`\`

The branch is \`feat/event-store-ingest\`, four commits, pushed. Nothing is merged — that is your call.`;

const TOOLS: [string, string, Record<string, unknown>][] = [
  ["Read", "src/store/ingest.ts", { file_path: "src/store/ingest.ts" }],
  ["Grep", "dedupe\\(", { pattern: "dedupe\\(", path: "src" }],
  ["Bash", "npm test -- ingest", { command: "npm test -- ingest" }],
  ["Edit", "src/store/ingest.ts", { file_path: "src/store/ingest.ts", old_string: "key(e.source, e.at)", new_string: "e.id" }],
  ["Read", "src/projection/rebuild.ts", { file_path: "src/projection/rebuild.ts" }],
  ["Bash", "node bench/rebuild.mjs", { command: "node bench/rebuild.mjs" }],
];

/** `turns` turns, the last one ending in the long reply. */
export function longChat(turns = 40): AsEvent[] {
  const out: AsEvent[] = [];
  const t0 = Date.parse("2026-11-29T06:00:00Z");
  for (let i = 0; i < turns; i++) {
    const id = `long-${i}`;
    const last = i === turns - 1;
    out.push({ t: "turn", id, at: new Date(t0 + i * 90_000).toISOString() });
    out.push({ t: "message", id, role: "user", text: last ? "Sum up what we did and what is left." : PROMPTS[i % PROMPTS.length], images: 0 });
    out.push({ t: "thinking", id: `${id}-think` });
    const n = last ? 0 : 1 + (i % 3);
    for (let k = 0; k < n; k++) {
      const [name, summary, input] = TOOLS[(i + k) % TOOLS.length];
      const tid = `${id}-tool-${k}`;
      out.push({ t: "tool.started", id: tid, name, summary, input, parentToolId: null });
      if (name === "Edit") out.push({ t: "diff", toolId: tid, path: summary, added: 1, removed: 1, hunks: [{ oldStart: 41, newStart: 41, lines: [" const seen = new Set<string>();", "-  const k = key(e.source, e.at);", "+  const k = e.id;", " if (seen.has(k)) continue;"] }] });
      out.push({ t: "tool.finished", id: tid, ok: !(name === "Bash" && i % 7 === 3), summary: name === "Bash" ? (i % 7 === 3 ? "1 failed, 213 passed" : "214 passed") : name === "Edit" ? "+1 −1" : "ok" });
    }
    const text = last ? LAST : i % 3 === 1 ? MEDIUM[i % MEDIUM.length] : SHORT[i % SHORT.length];
    out.push({ t: "message", id: `${id}-reply`, role: "assistant", text, images: 0 });
    out.push({ t: "turn.end", ok: true, durationMs: 20_000 + (i % 5) * 7_000, costUsd: 0.02 + (i % 4) * 0.01 });
  }
  return out;
}

/** A reply streamed in pieces after a message sent on the long-chat board, so following the end can be tried. */
export function cannedReply(n: number, prompt: string): { start: AsEvent[]; deltas: string[]; end: AsEvent[] } {
  const id = `sent-${n}`;
  const text = `You asked: “${prompt.trim()}”.\n\nThis is the canvas, so nothing runs — but the reply streams in pieces, as a real one does, so you can see the chat follow it to the end. A second paragraph makes it long enough to need a scroll on a small window, and a list:\n\n- the view stays at the bottom while you are there\n- scroll up and it stays where you put it\n- scroll back down and it follows again`;
  const deltas = text.match(/[\s\S]{1,24}/g) ?? [text];
  return {
    start: [{ t: "turn", id, at: new Date().toISOString() }, { t: "message", id, role: "user", text: prompt, images: 0 }, { t: "thinking", id: `${id}-think` }],
    deltas,
    end: [{ t: "message", id: `${id}-reply`, role: "assistant", text, images: 0 }, { t: "turn.end", ok: true, durationMs: 4_000, costUsd: 0.01 }],
  };
}
