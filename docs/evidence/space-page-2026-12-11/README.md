# Space page beside Library and Accounts (2026-12-11)

Evidence for step 3.1 of `agents/roadmaps/road-to-a-memory-that-travels-with-its-owner.md`:
the Space page rendered beside the Library and Accounts pages, in English and German.

## How the shots were made

Headless, with the window's own size from `tauri.conf.json` (1440×900), theme darcula, on the
seeded demo home of `apps/agent-nexus/gui/scripts/screenshots/v3-render.mjs`. `V3_SPACE=1` fills
an Agent Space home inside that temp home through the real `agent-space` CLI with made-up
entries and puts that CLI first on the seed's PATH. `V3_LOCALE` sets the browser language
the window follows.

```bash
cd apps/agent-nexus/gui
V3_OUT=<dir> V3_LOCALE=de-DE V3_CASES=seeded V3_THEMES=darcula V3_SPACE=1 \
  V3_CLICKS="Space" node scripts/screenshots/v3-render.mjs
# V3_CLICKS="Library" / "Accounts" (en), "Bibliothek" / "Konten" (de)
```

Each of the six runs reported `clean`: no page scroll, no text clipped without an ellipsis, no
button or tab wrapped onto a second line, nothing outside the window, no text drawn over text.

Everything shown is made up: accounts on `example.com`, the seeded demo sessions, Space entries
written for this run. No path of the person's machine is visible.

| | English | German |
|---|---|---|
| Space | `en-space.png` | `de-space.png` |
| Library | `en-library.png` | `de-library.png` |
| Accounts | `en-accounts.png` | `de-accounts.png` |

## What the comparison shows

Shared with Library and Accounts: the page title with one line of description under it, the
segmented tab control with counts below it, a bordered list as the body, a button at the top
right, the same width and margins. In German every tab and button stays on one line.

Where Space differs, left as it is (taste, not a defect):

1. Tab counts: Space writes `Notes · 4`; Library and Accounts write `Pinned 0`, `Accounts 5`.
2. The top-right action: Space has Refresh there and New entry on the tab row; Accounts has
   Add account there and Refresh on the tab row.
3. New entry is drawn in the accent outline; Add account in the neutral outline.
4. Space's list has no column header row; Library and Accounts are tables with one.
