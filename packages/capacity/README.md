# @event4u/capacity

The machine-capacity readers (roadmap
`agents/roadmaps/road-to-a-spawn-the-machine-can-carry.md`, step 3.9; OQ-RA6 = 2,
arena 2026-12-12). They read this machine, judge one start `go`, `hold` or
`unknown`, and read and write the one verdict file both products use. The
contract is `docs/contracts/machine-capacity.md`.

A private workspace package with no dependencies: the sources import only node
built-ins and each other. It is bundled into Agent Nexus at build time and is
never a runtime dependency (R5). Packages such as `packages/harness-seats`
import it by relative path.

## What is here

| Path | What |
|---|---|
| `src/probe.ts` | `Prober`: at most one probe process alive, with a timeout and back-off |
| `src/sample.ts` | `readSample`, `hostSources`, `isSample`, the per-OS parsers (meminfo, vm_stat, PSI, cgroup, pressure level) |
| `src/verdict.ts` | `verdict` (pure; debounce state in and out), `Reservations`, tiers, reasons, `STALE_MS` |
| `src/settings.ts` | the settings as values: keys, `CAPACITY_DEFAULTS` (hold off), `parseCapacityValue`, `isCapacityValue` |
| `src/verdict-file.ts` | `capacityRoot` / `CAPACITY_ROOT` (the contract's resolution order: `AGENT_SWITCH_HOME`, else `~/.agent-switch`), `verdictFilePath`, `writeVerdictFile` (whole, through a rename), `readVerdictFile` (a partial record is none; older than 10 s is stale), `clearVerdictFile` |
| `src/hold.ts` | `machineHold(tier)`: what a start outside Nexus's own admission reads — only a fresh `hold` whose writer holds, never `interactive`; unknown never holds |
| `bin/vendor.mjs` | writes the copy Nexus bundles (`apps/agent-nexus/src/vendor/capacity`) |

What stays in Nexus: admission (`admit`) with this process's reservations and
debounce, the readout (`capacityStatus`), and where the settings are stored
(`state.json` under `capacity`). Nexus's `src/capacity/probe.ts`, `sample.ts`,
`verdict.ts` and `verdict-file.ts` re-export the copy; `settings.ts` re-exports
the values and keeps the store.

## A change here reaches Nexus

```bash
cd packages/capacity && npm test
node packages/capacity/bin/vendor.mjs apps/agent-nexus           # write the copy
node packages/capacity/bin/vendor.mjs apps/agent-nexus --check   # fail on drift
cd apps/agent-nexus && npm run build && npm test
```

`tests/capacity-vendor.test.mjs` fails on drift and on a moved Nexus module that
is more than the re-export; `tests/capacity-verdict-outside.test.mjs` pins the
contract's resolution order to this package's code.
