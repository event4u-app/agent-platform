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
