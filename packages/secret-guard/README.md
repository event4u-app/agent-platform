# @event4u/secret-guard

The one secret detector of the event4u agent tools and the write guard every
product's writers pass before they write (roadmap
`road-to-privacy-that-holds-in-every-product.md`, D3, D4, steps 2.1-2.4). A
private workspace package: pure, no I/O, no network, no dependencies.

## What is here

| Path | What |
|---|---|
| `src/secret_detector.ts` | agent-config's `src/scripts/_lib/secret_detector.ts`: `scanText(text, { path?, rules? })`. |
| `src/egress_rules.ts` | agent-config's `src/scripts/_lib/egress_rules.ts`: the one rule table the detector reads. |
| `src/guard.ts` | The write guard: `guardWrite`, `requireGuard`, `describeRefusal`. |
| `src/index.ts` | The package entry. |
| `lib/directives.ts` | The allow/deny directives of the source-file gate `scripts/check-secrets.mjs` (`@event4u/secret-guard/directives`). Outside `src/`, so products do not vendor it. |

## Who writes the detector

Until the agent-config cutover (`road-to-agent-config-in-the-platform.md`, step
6.2) agent-config is the writer of `secret_detector.ts` and `egress_rules.ts`.
The two files here are copies, equal byte for byte except one line: the import
specifier in `secret_detector.ts` reads `./egress_rules.ts` instead of
`./egress_rules.js`, so Node runs the package without a build. Change agent-config
first, then copy. `tests/secret-guard-parity.test.mjs` at the repository root
checks both the sources and the findings of both copies over every file of the
shared corpus `tests/fixtures/secrets/`.

## The guard

```ts
import { guardWrite, requireGuard, describeRefusal } from "@event4u/secret-guard";

const guard = requireGuard(guardWrite);          // a missing or broken guard refuses
const r = guard("nexus.events", text);
if (!r.ok) throw new Error(describeRefusal(r));  // store, reason, categories only
write(text);
```

- `guardWrite(store, text, { refuseAt?, path? })` refuses on any finding at or
  above `refuseAt` (default `high`).
- A refusal is `{ ok: false, store, reason, findings }`. `reason` is
  `secret-found`, `guard-missing` or `guard-failed`; each finding carries `rule`,
  `kind` (the category), `line`, `column`, `confidence` and `masked: "<masked>"`.
  No byte of the matched value, not even the detector's own 4+2 character preview.
- `requireGuard(guard)` makes failing closed the default: `undefined` or `null`
  returns a guard that refuses every write with `guard-missing`; a guard that
  throws or answers something other than a result refuses with `guard-failed`
  and drops the error, which may quote the text.

What the detector does not catch at high confidence is listed by name in
`tests/fixtures/secrets/limits.txt`.

## Directives in source files

The root gate `scripts/check-secrets.mjs` (`pnpm secrets:check`, CI's `platform`
job) fails on every high-confidence finding in a tracked file. A confirmed false
positive gets a directive in a comment, in the style of PHPStan's ignore comments:

```rust
// secret-allow-next-line db-connection-uri -- names the URI shape redact_word strips; no credential
// <the line the gate reported>
```

| Directive | Mutes |
|---|---|
| `secret-allow-next-line <rule>[,<rule>] -- <reason>` | those rules on the next line; on a comment line of its own |
| `secret-allow-line <rule>[,<rule>] -- <reason>` | those rules on its own line; a trailing comment |
| `secret-allow-file <rule>[,<rule>] -- <reason>` | those rules in the whole file; in the leading comment block, within the first 10 lines |
| `secret-deny-next-line`, `secret-deny-line`, `secret-deny-file` (optional `-- <reason>`) | nothing: they force the scan |

- A rule id (the `rule` the gate prints, or `entropy`) and a non-empty reason
  without quote characters are mandatory. A directive without them, with an unknown rule id or name, in the
  wrong place, or one that mutes nothing (like PHPStan's
  `reportUnmatchedIgnoredErrors`) fails the gate.
- Comment openers: `//`, `#`, `/* */`, `<!-- -->`, `--`. In Markdown only
  `<!-- -->`, so prose and code fences that show the syntax are not read.
- **Precedence:** `secret-deny` wins over every allow: over a directive, over a
  `.secret-allow` entry, and over the gate's path excludes (`tests/`,
  `fixtures/`, …), whose files are then scanned; on a deny-covered line an
  `.example` / `.sample` path no longer demotes a finding. Then the allow directives, then
  the bare marker, then `.secret-allow` (`path` or `path:line`, every rule).
- The bare `secret-allow` (the detector's old line mute) still mutes every rule on
  its line, but the gate prints it as deprecated with the rules it muted.
- **Smuggling:** a directive is read only in comment position: its opener at line
  start, after whitespace or after closing punctuation, with balanced quotes
  before it; a reason holding a quote character (one that could close a raw or
  dollar-quoted string) is refused. So a directive inside a string literal next to
  a real key is refused and reported. A block comment ends at its closer, and a
  second comment on the same line (say a deny) is read too. Error messages never
  repeat what was written in a rule slot. Not covered: a comment-looking line
  inside a multi-line string (template literal, heredoc, YAML block scalar).
- The detector's own `secret-allow` line mute is defused before the gate scans, so
  only the rules a directive names are muted. The write guard ignores every marker.

## Using it from a product built with `tsc`

The entry is TypeScript source with `.ts` import specifiers. A product compiled by
`tsc` needs `allowImportingTsExtensions` with `rewriteRelativeImportExtensions`
(TypeScript 5.7+) or a bundler; a product run by Node 22.18+ imports it as is.

## Not yet converged (D4)

D4 says agent-config's two pattern sets converge on this detector, with the
privacy floor's extra classes as rules. The privacy floor
(`knowledge_global_redaction.ts`, which runs `ai_council/redact_low_impact_entry.ts`)
has classes this table does not have yet. They are not ported here: they are
privacy classes rather than credentials, several need caller configuration, and
their regexes are pinned to a retired Python implementation, so moving them into
this table is a behaviour change that belongs to agent-config's writer:

- `email` (the floor's permissive shape; the table's `email` identifier row differs)
- `project_path` (`/Users/`, `/home/`, `/opt/`, `/private/`, drive letters, configured repo root)
- `internal_hostname` (`*.internal`, `*.local`, configured private domains)
- `monetary_amount`
- `customer_name` (caller-supplied list)
- `sql_identifier` (caller-supplied list)
- `long_code_excerpt` (backtick run over 40 characters)
- `secret` by raw-key prefix with a 6-character value, and the inline `api_key` shape
- `hidden_unicode` (invisible characters)
- `external_source` (source-confidentiality denylist, read from a file)
