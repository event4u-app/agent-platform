# @event4u/protocol

The shapes both desktop products use to talk to their CLIs and to the agent-config
server (roadmap `agents/roadmaps/road-to-one-platform-repo.md`, step 6.2). Agent
Switch and Agent Nexus each had their own copy of these `interface`/`type`
declarations in `gui/src/ipc.ts`; here they are written once.

A private workspace package: type declarations only, no runtime code. Both GUIs
import the shapes type-only, so nothing is bundled and the built output is
unchanged. A change here reaches a GUI when `bin/vendor.mjs` regenerates its copy
(the drift test fails until then); after that, `tsc` fails in each GUI that uses
the shape in a way the change breaks. It checks the code against the shapes, not
the CLI's real output: `ipc.ts` still casts the parsed JSON.

## What is here

| Path | What | Step |
|---|---|---|
| `src/shapes.ts` | the shared declarations: `ProviderId`, the agent-config server shapes (`AcStatus`, `AcError`, `AcApiResponse`), `LauncherRow`, `NotifyConfig`, follow (`FollowTarget`, `FollowStatus`), pools (`PoolRow`, `PoolListRow`, `PoolProposal`), `DesktopInstanceRow`, `DoctorCheckRow`, activity (`ActivityEntryKind`, `ActivityEntry`), guard (`GuardPolicy`, `GuardStatus`) | 6.2 |
| `src/index.ts` | the type-only re-export list | 6.2 |
| `bin/vendor.mjs` | writes the copy each GUI imports (`<product>/gui/src/vendor/protocol`) | 6.2 |

Only shapes that are identical in both products belong here. A shape that differs,
or that refers to a type living elsewhere in one product, stays in that product.

## Bundling

Each GUI is its own Vite bundle and may not import outside its product
(`scripts/check-boundaries.mjs`), so it carries a generated copy, as with
`packages/agent-core`:

```bash
node packages/protocol/bin/vendor.mjs apps/agent-switch          # write the copy
node packages/protocol/bin/vendor.mjs apps/agent-switch --check  # fail on drift
```

`tests/protocol-vendor.test.mjs` fails on drift in either product; this package's
own test pins the shape names and fails on any runtime code.
