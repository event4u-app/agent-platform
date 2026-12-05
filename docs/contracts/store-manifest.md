# Store manifest

Every product of this repository declares the places it stores data in one
file beside the product: `apps/<product>/store-manifest.json`. The platform
reads every manifest with one check, `scripts/check-stores.mjs`, in CI and
before a release tag. The platform declares; each product enforces (privacy
roadmap D1). There is no central store.

The row shape is agent-config's source registry
(`apps/agent-config/src/config/source-registry.json`) plus four fields:
`root`, `guard`, `markers` and `session_text`. agent-config's registry parses as a manifest
unchanged; it stays outside the check by name until agent-config's writer
freeze (`road-to-agent-config-in-the-platform.md` 6.2, privacy step 1.5).

## File

```json
{
  "$comment": "why this product stores what it stores",
  "product": "agent-nexus",
  "scan_dirs": ["src"],
  "reviewed_not_writers": [
    { "file": "src/x.ts", "root": "swarms.json", "reason": "reads only" }
  ],
  "stores": [ { "…": "one row per store, below" } ]
}
```

| Key | Meaning |
|---|---|
| `product` | the module name in `scripts/products.mjs` |
| `scan_dirs` | folders, relative to the product, the writer scan reads |
| `reviewed_not_writers` | a file the scan flags that a reviewer found writes no store; each needs a `reason` |
| `stores` | one row per store |

## Row

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | unique within the manifest |
| `path` | yes | where the store lives, relative to its `root` |
| `root` | no, default `repo` | `repo` (inside this repository), `workspace` (inside the repository the person works in, which this check cannot inspect; the row says how the store stays untracked there), `home` (the user's home), `app-data` (the OS application-data folder), `temp`, `keychain` (the OS credential store), `none` (a declared non-store: nothing is written, the row says why) |
| `format` | yes | what the bytes are |
| `writer` | yes | product files that write it, relative to the product |
| `readers` | yes | product files that read it |
| `privacy` | yes | `public`, `project`, `personal` or `secret` |
| `owner` | yes | `user`, `project`, `team` or `machine` |
| `delete_path` | yes | how a person deletes it |
| `hosts` | yes | which agent hosts or platforms it applies to |
| `status` | yes | `active`, `parked` or `retired` |
| `read_only` | no | `true` for a store the product reads and never writes |
| `guard` | for a written row | the name of the guard every writer passes (`secret-guard`), or `{ "reason": "…" }` saying why none is needed or when it arrives |
| `markers` | no | string literals that name the store in source code; the writer scan looks for them. Default: the row's `path` |
| `session_text` | no | `true` for a store that keeps text out of a session at rest: prompts, transcripts, session titles or summaries, tool-call summaries, messages, files dropped into a chat, screenshots. A store that holds only ids, folders, numbers or the product's own fixed text leaves it out. `privacy status --json` carries it on each store; the desktop app lists these stores |
| `note` | no | anything a reader needs |

## What the check refuses

1. **A private store on a tracked path.** A row owned by `user`, or classed
   `personal` or `secret`, with `root: repo` whose path Git would track.
2. **A written row without a guard.** Neither a guard name nor a reason.
3. **A named guard nobody calls.** A row naming `secret-guard` whose writers
   do not reference the guard package.
4. **An unnamed writer.** A file under `scan_dirs` with a write call next to a
   store's marker that the row does not name as a writer and no
   `reviewed_not_writers` entry excuses.
5. **A malformed row.** A missing or unknown required field, a writer file that
   does not exist, two rows with one name.

The writer scan reads source text, so a path built across several helpers is
missed. That is why the manifest is reviewed and not only scanned.

## Limits

The check proves what a product declares and what its source text shows; it
does not watch a running product. The run-time sweep of privacy step 0.3 is
the second half: a typical run in a fresh home, then every new file accounted
for in the manifest.
