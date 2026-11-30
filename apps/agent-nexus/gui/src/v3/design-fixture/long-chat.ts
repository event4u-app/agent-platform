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

## Files

- \`src/store/ingest.ts\` — dedupe by event id
- \`src/store/ingest.test.ts\` — two events with one timestamp; waits for the write on Windows
- \`src/projection/rebuild.ts\` — writes in batches of 1,000 rows
- \`bench/rebuild.mjs\` — the 120k-event fixture
- \`src/store/store.ts\` — \`append\`, with \`put\` as a deprecated alias
- \`src/store/errors.ts\` — \`path:line\` in front of every message
- \`src/store/index.ts\` — seeks to the nearest index entry
- \`src/cli/events-tail.ts\` — the \`--since\` flag
- \`docs/store.md\` — \`append\` and the retry policy
- \`CHANGELOG.md\` — under *Unreleased*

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

/** One chat's material: what you ask, what the agent runs, how it answers. */
interface Topic {
  prompts: string[];
  short: string[];
  medium: string[];
  last: string;
  lastPrompt: string;
  tools: [string, string, Record<string, unknown>][];
  diff: string[];
  passed: string;
  /** One reply per prompt, so each answer fits its question; without it, short and medium replies take turns. */
  replies?: string[];
  /** Per prompt, which of `tools` it runs (a question to measure runs no Edit); without it, they take turns. */
  toolsFor?: number[][];
  /** The prompt whose test run fails, as its reply says (the flaky test, the contrast check); the others pass. */
  fails?: number;
  /** A message sent with screenshots, `fromEnd` turns before the last (owner, 2026-11-30: images in the chat). */
  shots?: { fromEnd: number; n: number; prompt: string; reply: string; tools: number[] };
}

const STORE: Topic = {
  prompts: PROMPTS,
  short: SHORT,
  medium: MEDIUM,
  last: LAST,
  lastPrompt: "Sum up what we did and what is left.",
  tools: TOOLS,
  diff: [" const seen = new Set<string>();", "-  const k = key(e.source, e.at);", "+  const k = e.id;", " if (seen.has(k)) continue;"],
  passed: "214 passed",
  toolsFor: [[0, 1], [3, 2], [2], [4, 5], [3, 5], [0, 2], [1, 3], [0], [3, 2], [1], [3, 2], [5]],
  fails: 5,
  // One answer per question, in PROMPTS' order.
  replies: [
    MEDIUM[0],
    "Fixed: the dedupe key is the event id now. The new test `ingest keeps two events with the same timestamp` fails on the old code and passes on the new.",
    "All 214 tests pass.",
    MEDIUM[1],
    "Batched: one transaction per 1,000 rows. The rebuild takes 1.6 s on the big fixture (was 8.1 s); `Store`'s API is unchanged.",
    MEDIUM[2],
    "Renamed in 14 files; the docs now say `append`. `put` stays as a deprecated alias for one release.",
    "Failed writes are retried three times, 200 ms apart, then the batch is kept on disk and retried at the next start. Nothing is dropped silently.",
    MEDIUM[3],
    SHORT[3],
    "Added: `events tail --since <ISO time>` seeks to the nearest index entry before that time and reads from there.",
    "Ran it twice on a copy of the big log: the second run finds nothing to do and changes no row.",
  ],
};

/** The Theme system session's chat (the board's open session), so its chat reads as its own work. */
const THEMES: Topic = {
  prompts: [
    "Make Darcula the default theme for new installs, but keep what people picked.",
    "Why does the light theme's warn colour fail contrast on the panel?",
    "Fix it without changing the hue too much.",
    "Run the theme tests.",
    "Add JetBrains Light and Dark from the IntelliJ palettes.",
    "The terminal ignores the theme until a restart. Can you see why?",
    "Make the accent follow the theme unless someone chose Agent Switch's.",
    "Check every theme against the contrast floor and list the ones that fail.",
    "Rename `tone` to `palette` in the theme registry.",
    "Does the scrollbar follow the theme?",
    "Write the changelog entry for the theme picker.",
    "Show me the picker in Solarized Light.",
  ],
  short: ["Done.", "All 96 theme tests pass.", "Renamed in 9 files.", "Yes: the thumb uses `--ac-muted` at 40 %, so it follows every theme."],
  medium: [
    "The warn colour is `#c77d1a` on `#f7f8fa`: **3.1 : 1**, under the 4.5 floor for text. `ensureContrast` only ran on the text tokens, not on the tint pairs.\n\nI now run it on `warn-text` against `panel` and `bg`, which darkens it to `#9a5f10` (4.7 : 1).",
    "The terminal reads its colours once, when it is made. A theme change updates the CSS variables but not xterm's `theme` option.\n\nThe sheet now listens for the theme and sets `term.options.theme` again — no restart.",
    "Contrast check over 18 themes:\n\n- 15 pass everywhere\n- **Solarized Light**: `muted` on `panel` 3.9 : 1\n- **Nord**: `faint` on `bg` 2.8 : 1 (faint is allowed below 4.5, but not below 3)\n- **GitHub Light HC**: fine, the check had read the wrong file",
    "The picker shows each theme as a small window: title bar, a session row, a bit of terminal. Solarized Light reads well; its accent is the yellow, which I kept off the text.",
  ],
  last: `Here is where the theme work stands.

## Done

1. **Darcula is the default** for new installs; a theme someone picked stays picked.
2. **Contrast**: every token pair the app uses is checked against 4.5 : 1 (3 : 1 for faint). Three themes needed fixes.
3. **JetBrains Light and Dark** come from the IntelliJ palettes.
4. **The terminal follows the theme** at once, no restart.
5. **Accent**: follows the theme unless you chose Agent Switch's orange.

## Themes changed

| Theme | Token | Before | After |
| --- | --- | --- | --- |
| Agent Switch Light | warn-text | 3.1 : 1 | 4.7 : 1 |
| Solarized Light | muted | 3.9 : 1 | 4.6 : 1 |
| Nord | faint | 2.8 : 1 | 3.2 : 1 |

## Files

- \`gui/src/v3/themes/registry.ts\` — Darcula first, JetBrains Light and Dark added
- \`gui/src/v3/themes/resolve.ts\` — \`ensureContrast\` on the tint pairs; \`tone\` is \`palette\`
- \`gui/src/v3/themes/contrast.test.ts\` — every theme against the floor
- \`gui/src/redesign/screens/terminal-sheet.tsx\` — the terminal follows the theme
- \`gui/src/v3/appearance.tsx\` — the accent follows the theme unless you chose orange
- \`scripts/contrast.mjs\` — the check over all 18 themes
- \`CHANGELOG.md\` — the theme picker, under *Unreleased*

## Left

- The picker has no search; with 18 themes it is fine, with 40 it would not be.
- High-contrast themes do not yet raise the focus ring's width.

\`\`\`bash
npx vitest run src/v3/themes   # 96 passed
\`\`\`

The branch is \`feat/themes\`, PR #145, CI green. Nothing is merged — that is your call.`,
  lastPrompt: "Sum up the theme work and what is left.",
  shots: {
    fromEnd: 2,
    n: 4,
    prompt: "Four screenshots of the Sessions list in the light themes. In the first one the line under the selected row is hard to read — is that the faint token?",
    reply: "Yes. In **JetBrains Light** the selected row's second line uses `faint` (`#c4c7cf`) on the selection (`#dfe1e5`): **1.4 : 1**. The other three use `muted` there and pass.\n\nThe row should use `muted` when selected, as it does unselected — one class in `SessionRow`, no theme change.",
    tools: [0, 1],
  },
  tools: [
    ["Read", "src/v3/themes/registry.ts", { file_path: "src/v3/themes/registry.ts" }],
    ["Grep", "ensureContrast", { pattern: "ensureContrast", path: "src/v3/themes" }],
    ["Bash", "npx vitest run src/v3/themes", { command: "npx vitest run src/v3/themes" }],
    ["Edit", "src/v3/themes/resolve.ts", { file_path: "src/v3/themes/resolve.ts", old_string: "warn: p.warn", new_string: "warn: ensureContrast(p.warn, p.panel, 4.5)" }],
    ["Read", "src/redesign/screens/terminal-sheet.tsx", { file_path: "src/redesign/screens/terminal-sheet.tsx" }],
    ["Bash", "node scripts/contrast.mjs", { command: "node scripts/contrast.mjs" }],
  ],
  diff: [" const tones = {", "-  warn: p.warn,", "+  warn: ensureContrast(p.warn, p.panel, 4.5),", "   ok: p.ok,"],
  passed: "96 passed",
  toolsFor: [[0, 3], [1, 5], [3, 2], [2], [0, 3], [4, 3], [0, 3], [5], [1, 3], [0], [0], [0]],
  fails: 1,
  replies: [
    "Done: a fresh install starts in Darcula; a theme already in `~/.agent-switch/gui.json` is kept.",
    "The warn colour is `#c77d1a` on `#f7f8fa`: **3.1 : 1**, under the 4.5 floor for text. `ensureContrast` only ran on the text tokens, not on the tint pairs.",
    "I run `ensureContrast` on `warn-text` against `panel` and `bg` now. It darkens the colour to `#9a5f10` (4.7 : 1) and keeps the hue.",
    "All 96 theme tests pass.",
    "Added both, from the IntelliJ palettes: JetBrains Light and JetBrains Dark. They show in the picker after Darcula.",
    "The terminal reads its colours once, when it is made. A theme change updates the CSS variables but not xterm's `theme` option.\n\nThe sheet now listens for the theme and sets `term.options.theme` again — no restart.",
    "Done: the accent follows the theme; once you choose Agent Switch's orange in Appearance, it stays.",
    "Contrast check over 18 themes:\n\n- 15 pass everywhere\n- **Solarized Light**: `muted` on `panel` 3.9 : 1\n- **Nord**: `faint` on `bg` 2.8 : 1 (faint may sit under 4.5, not under 3)\n- **Agent Switch Light**: the warn colour, fixed above",
    "Renamed in 9 files; the registry, the resolver and their tests say `palette` now.",
    "Yes: the thumb uses `--ac-muted` at 40 %, so it follows every theme.",
    "Drafted under *Unreleased*: “Themes — 18 to pick from, Darcula by default; the terminal follows the theme at once.”",
    "The picker shows each theme as a small window: title bar, a session row, a bit of terminal. Solarized Light reads well; its accent is the yellow, which I kept off the text.",
  ],
};

const TOPICS = { store: STORE, themes: THEMES };

/** `turns` turns, the last one ending in the long reply. `topic`: whose chat — the event store's, or the theme system's. */
export function longChat(turns = 40, topic: keyof typeof TOPICS = "store"): AsEvent[] {
  const T = TOPICS[topic];
  const out: AsEvent[] = [];
  const t0 = Date.parse("2026-11-29T06:00:00Z");
  for (let i = 0; i < turns; i++) {
    const id = `long-${i}`;
    const last = i === turns - 1;
    out.push({ t: "turn", id, at: new Date(t0 + i * 90_000).toISOString() });
    const shot = T.shots && i === turns - 1 - T.shots.fromEnd ? T.shots : null;
    out.push({ t: "message", id, role: "user", text: last ? T.lastPrompt : shot ? shot.prompt : T.prompts[i % T.prompts.length], images: shot ? shot.n : 0 });
    out.push({ t: "thinking", id: `${id}-think` });
    const picks = last ? [] : shot ? shot.tools : (T.toolsFor?.[i % T.toolsFor.length] ?? Array.from({ length: 1 + (i % 3) }, (_, k) => (i + k) % T.tools.length));
    for (const [k, at] of picks.entries()) {
      const [name, summary, input] = T.tools[at];
      const tid = `${id}-tool-${k}`;
      out.push({ t: "tool.started", id: tid, name, summary, input, parentToolId: null });
      if (name === "Edit") out.push({ t: "diff", toolId: tid, path: summary, added: 1, removed: 1, hunks: [{ oldStart: 41, newStart: 41, lines: T.diff }] });
      const failed = name === "Bash" && (T.fails == null ? i % 7 === 3 : i % T.prompts.length === T.fails);
      out.push({ t: "tool.finished", id: tid, ok: !failed, summary: name === "Bash" ? (failed ? `1 failed, ${T.passed}` : T.passed) : name === "Edit" ? "+1 −1" : "ok" });
    }
    const text = last ? T.last : shot ? shot.reply : T.replies ? T.replies[i % T.replies.length] : i % 3 === 1 ? T.medium[i % T.medium.length] : T.short[i % T.short.length];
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
