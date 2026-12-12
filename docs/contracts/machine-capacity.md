# Machine capacity

One verdict about one machine, read by Agent Nexus and Agent Config before they
start another agent: `go`, `hold` or `unknown`, with the reason. Source roadmap:
`agents/roadmaps/road-to-a-spawn-the-machine-can-carry.md` (Phase 1, steps 3.6
and 3.8; decisions D1–D4).

## The verdict file

| Item | Rule |
|---|---|
| Location | `<state root>/capacity/verdict.json`. The state root is Nexus's `ROOT`: `$AGENT_SWITCH_HOME`, else `~/.agent-switch` (`apps/agent-nexus/src/profiles.ts`). Agent Config reads it there; it keeps no copy under its own root. |
| Format | One JSON object, written whole through a temp file and a rename, so a reader sees the old file or the new one. |
| Writer | One: the Nexus service that owns `daemon.pid` (writer election is that file; a second process does not write). Phase 2 lets Agent Config's status line write it when no Nexus service holds the role — an AC handover after its writer freeze (6.2); until then AC reads only. |
| Cadence | Every 2 s while the service runs (step 3.1). Hooks never sample. |
| Staleness | A record whose `sampledAt` is more than **10 s** old is stale. A stale record reads as `unknown`. |
| Validity | A reader uses a record only when it is whole: every field below present and of its kind, `sample` with every field present (a value or `null`), `candidates` with `r10`, `r15` and `r20` each `go`, `hold` or `unknown`. A partial or malformed record (a `writer.product` other than the two named below included) reads as no file — Nexus's own admission and readout then take a live reading; `machineHold`, which reads the file only, reads `unknown` — never as part of a reading. |
| Code | `packages/capacity/` (sampler, verdict, settings as values, verdict file, `machineHold`), vendored into Nexus as `apps/agent-nexus/src/vendor/capacity/`; `apps/agent-nexus/src/capacity/` keeps admission, the readout and the settings store (D4, OQ-RA6 = 2, arena 2026-12-12). |

### Fields

| Field | Type | Meaning |
|---|---|---|
| `version` | `1` | The record's shape. |
| `verdict` | `go` · `hold` · `unknown` | The machine verdict for `tier`. |
| `reason` | string | A stable code (below), so a reader can put it in its own words. |
| `sampledAt` | number | Epoch milliseconds of the reading the verdict was made from. |
| `tier` | `interactive` · `verify` · `batch` · `background` | The tier the verdict was made for; the writer uses `batch` (any start that may wait). |
| `writer` | `{ pid, product }` | Who wrote it; `product` is `agent-nexus` (or `agent-config` after Phase 2). |
| `hold` | boolean | Whether the writer holds starts on the verdict (the `hold` setting). `false`: shadow, readout only. |
| `wouldHold` | boolean | The machine would hold a start that may wait. |
| `sample` | object | The reading: `host`, `memory {availableBytes, totalBytes, source}`, `cgroup`, `psi {memorySome10, cpuSome10, source}`, `macPressure`, `load {avg1, cores, perCore}`, `cpu`. A field it could not read is `null`. |
| `candidates` | `{ r10, r15, r20 }` | The verdict under each reserve (hold when less than 10 / 15 / 20 % of memory stays free), side by side. |
| `active` | `r10` · `r15` · `r20` | The candidate the `reservePercent` setting picks. |

### Reason codes

`ok`, `hold-pending` (one holding sample; the second in a row holds), `memory-low`,
`cgroup-memory` (the container's quota is what binds), `memory-pressure` (PSI),
`cpu-pressure` (PSI, only when `psiCpuHold` is set), `mac-pressure-warn`,
`mac-pressure-critical`, `load-high`, `stale`, `no-reading`. A reader shows an
unknown code as a generic wait, never as an error.

## Rules

- **Unknown never holds** (D2). No reading, a stale one, a probe that hung or
  failed, or a reading without one usable signal is `unknown`, and `unknown`
  starts the agent.
- **Usable signal:** a memory reading or a pressure reading (PSI memory or CPU,
  the macOS level). The load average alone is not one: it needs no probe, so it
  outlives a probe that hung or failed, and counts only beside one of them. On
  macOS the pressure level alone or `vm_stat` alone still counts (with the load
  average beside it); both missing is `unknown`, however high the load. On Linux
  `MemAvailable`, a cgroup memory limit or PSI each counts; on Windows the
  available memory.
- **Combination:** any holding signal holds; no usable signal is `unknown`; else `go`.
- **Tiers:** `interactive` (the person's own start) never waits — it reads `go`
  with `wouldHold` set, and never waits for a probe: with no fresh verdict file
  it is admitted at once without a reading (still counted as a reservation). `verify` (review, judge, test seat) waits but is never
  dropped and never reads as passed. `batch` and `background` wait.
  Harness seats (`packages/harness-seats`) start as `verify`: with the harness
  setting `seats.machineHold` on (default off), `convene` reads `machineHold`
  of `packages/capacity` once, before the first seat call (a review is one
  start: admitted, it runs to its end); a hold — only a fresh record that says
  `hold` from a writer whose hold is on — returns `held` without calling a
  seat, and the gate stays shut until a later call finds room.
- **Debounce:** a measured signal flips go → hold only on the second holding
  sample in a row. Room already promised to admitted starts holds at once.
- **Admission on the file:** a start judged on a fresh verdict file that says
  `hold` holds too (same reason) — the writer already debounced it, so a new
  process's own fresh debounce never turns it back into `hold-pending`. A file
  that says `go` is judged again with this process's reservations on top.
- **Hysteresis:** once holding on memory, the hold releases only at the reserve
  plus 3 points (r15 releases at 18 % free).
- **Reservations:** every admitted start, interactive ones included, counts as
  `reservationMiB` until its measured weight replaces it or `reservationTtlSeconds`
  pass. In memory only: nothing is stored, nothing survives a restart; there is
  no lease store (non-goal).
- **Start anyway** lifts the machine hold for that one start only, never a harness gate (D3).

## Readers per system

| System | Memory | Pressure | CPU |
|---|---|---|---|
| Linux | `MemAvailable` / `MemTotal` (`/proc/meminfo`); under a cgroup v2 `memory.max` — the process's own group or any ancestor up to the mount's root, the one with the least room (`memory.max` − its own `memory.current`) — that room and size when it leaves less than the host | PSI `some avg10` of `/proc/pressure/memory` and `cpu`; confined by a memory limit, the binding group's own `memory.pressure` | load average per core, cores capped by the smallest `cpu.max` on that walk as a fractional count (`50000 100000` is 0.5 cores, never rounded up; at least 0.01) |
| WSL | as Linux | as Linux | load average ignored (it counts waits on the Windows side) |
| macOS | `vm_stat`: free + speculative + inactive pages × the page size it prints, of `os.totalmem()` | `sysctl -n kern.memorystatus_vm_pressure_level` (1 normal, 2 warn, 4 critical) | load average per core |
| Windows | `os.freemem()` / `os.totalmem()` | none | `unknown` |

On macOS `memory_pressure -Q` prints only a free percentage, not a level, so the
level comes from the sysctl. Probe commands run one at a time; a probe that
does not answer within 800 ms is ended and reads as `unknown`, and the next try
waits 1 s, doubling to at most 60 s, reset by a success.

## Settings

Stored in Nexus's `state.json` under `capacity`, only where they differ from the
default. Defaults: AI council 2026-12-10.

| Key | Default | Accepts | Meaning |
|---|---|---|---|
| `hold` | `false` | on, off | Whether Nexus holds a start on `hold`. Off: shadow, the verdict is shown and nothing waits. |
| `reservePercent` | `15` | 10, 15, 20 | The active candidate. |
| `reservationMiB` | `1024` | 1 – 1048576 | What one admitted start counts as. |
| `reservationTtlSeconds` | `90` | 1 – 3600 | How long a reservation counts without a measured weight. |
| `psiMemoryHold` | `10` | 0 – 100, off | PSI memory `some avg10` that holds. |
| `psiCpuHold` | off | 0 – 100, off | PSI CPU; off reports it only. |
| `macPressureHold` | `warn` | warn, critical, off | The macOS level that holds. |
| `loadPerCoreHold` | `2` | 0 – 1000, off | Load average per core that holds. |

No setting is added to Agent Config (owner directive 2026-10-12). A Nexus dial
beyond these thresholds waits on OQ-RA1.

## Readers outside Nexus

A product that does not import `apps/agent-nexus/` (Agent Environment reads the
verdict before it starts an environment, and must work without Nexus) finds the
file from this data, not from Nexus's code:

```json capacity-resolution
{
  "root": [{ "env": "AGENT_SWITCH_HOME" }, { "home": ".agent-switch" }],
  "file": "capacity/verdict.json",
  "staleAfterMs": 10000,
  "absent": "unknown",
  "stale": "unknown"
}
```

- `root` is tried in order: the first environment variable that is set is the
  state root; else the person's home directory joined with `home`. `file` is
  joined below the root with the platform's separator.
- A record counts only when it is whole (§ The verdict file, Validity). An
  absent, unreadable, partial or stale file is `unknown`, and `unknown` never
  holds: the product starts as if no verdict existed. It never waits for Nexus
  and never starts the Nexus service to get one.
- The product only reads. It never writes, renames or removes the file (one
  writer, above).
- The verdict covers the machine only. A limit of the product's own — a
  container engine's memory cap that binds before the machine does — is the
  product's to read; the verdict does not take it on.
- A product may read the file by this data alone, or import the readers from
  `packages/capacity` (`readVerdictFile`, `machineHold`), which implement this
  block; the readers moved there with OQ-RA6 = 2 (arena 2026-12-12).

`tests/capacity-verdict-outside.test.mjs` resolves the file from this block in a
folder outside `apps/agent-nexus/` and pins the block to Nexus's `ROOT`, the
package's `capacityRoot`, the path its writer and reader default to, and the
staleness.

## Surfaces

| Surface | What |
|---|---|
| CLI | `agent-nexus capacity status [--json]` (read only: a fresh verdict file, else a live reading), `capacity hold on\|off\|status [--json]`, `capacity set <key> <value\|default> [--json]`, `capacity settings [--json]`, `capacity clear` |
| `status --json` | `{ verdict, reason, sampledAt, ageMs, stale, writer, hold, sample, candidates, active, waiting, source }`; `source` is `file` or `live`, `writer` is `null` for a live reading |
| remote rpc | `capacity.status`, scope `view`, open to the owner's own login (`apps/agent-nexus/docs/contracts/remote.md`) |
| MCP | `capacity_status`, tier 0, group `link`, read-only, behind the catalog (`nexus_find` / `nexus_read`, so a server needs `--groups …,catalog`), not a main tool: the main list stays inside its byte budget (`docs/contracts/mcp.md`) |
| Window, tray | the reason, a pressure chip and the hold switch (step 3.3) |

## Way out

| Way in | Way out |
|---|---|
| The verdict file | `agent-nexus capacity clear`; `uninstall --force` removes the whole root (`store-manifest.json` row `capacity-verdict`) |
| The writer role | `agent-nexus service uninstall` |
| The hold | `agent-nexus capacity hold off` — back to shadow without stopping the service |
| A threshold | `agent-nexus capacity set <key> default` |
| An AC-written verdict (Phase 2) | AC's own uninstall path, named in handover H2 |
