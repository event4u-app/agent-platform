# Environment tiers — reading page

Phase 0 of `road-to-environments-wherever-they-run` (closed 2026-12-15; its archive is git-ignored). Read on 2026-12-13 at
`origin/main` 567b73d9e7. Paths are relative to `apps/agent-environment/` unless they say
otherwise. Every later step of that roadmap cites this page.

## 0.1 What exists today

### The `machine` command

| Subcommand | What it does | Who may | Where |
|---|---|---|---|
| `machine list` | the laptop's machine records; `--json` gives `{machines}` | anyone | `src/commands/machine.ts:60` |
| `machine add <name> --ssh <alias>` | records a machine reached over an SSH alias; nothing is contacted | a person | `src/commands/machine.ts:65` |
| `machine install <name>` | sends a pinned Node.js and the built package over SSH, installs a runtime, a home and a crontab sweep line on the host | a person | `src/commands/machine.ts:79`, `:109` |
| `machine connect <name> [<env>] [--port <n>]` | an SSH port forward bound to the laptop's 127.0.0.1 | anyone | `src/commands/machine.ts:94`, `:166` |
| `machine uninstall <name> [--data]` | refuses while environments remain unless `--data`; then removes them with their data, the runtime, the home and the sweep line | a person | `src/commands/machine.ts:82`, `:138` |
| `machine remove <name> [--force]` | forgets the record on the laptop; refuses while installed unless `--force` (which leaves the host as it is) | a person | `src/commands/machine.ts:85` |
| `--machine <name>` on another command | runs that command on the host after sending its trees when it reads them | as the command | `src/commands/machine.ts:206` |

- **Forwarded commands:** plan, up, start, stop, remove, status, url, logs, lifetime, settings,
  doctor, sweep, unshare, switch, reset, caches, whoami, home (`src/commands/machine.ts:42`).
- **Not forwarded:** `share`, refused with "on a rented host its network is the internet"
  (`src/commands/machine.ts:208`). This is the one network rule, and it is the same for every
  machine.
- **The record** (`store-manifest.json`, store `environment-machines`):
  `.event4u/environment/machines.json`, `{name, ssh, added, installed}`. There is **no tier, no
  network kind and no default machine** in it; the settings (`src/settings.ts:36`) hold the four
  clocks only.

### What crosses to a host

From `send` (`src/commands/machine.ts:273`) and the trust boundary in
`agents/roadmaps/road-to-an-environment-on-another-machine.md`:

- **Trees:** one snapshot commit per Git tree, pushed over the same SSH; the person's index and
  branch are untouched.
- **Secrets:** only the keys the manifest names, sent on standard input (`plan.secrets`); an
  untracked `.env` never travels whole (`:299`).
- **The package:** sent by `install`.
- **What does not cross:** no key, password or host key is stored; nothing is mounted.
- **The caller's role:** a forwarded agent call carries `FORWARDED_AGENT`, so the opening rules
  hold on the host (`:215`).

### What the windows can do

- **Machine choice:** neither window sends `--machine`. `AE:gui/src/ipc.ts` `ARGS` has no machine
  argument, and `NX:gui/src/ipc.ts` `environment*` has none either.
- **Start dialog:** `packages/environment-ui`'s StartDialog has a lifetime picker and no machine
  field.
- **Machine actions:** no window lists, adds, installs, uninstalls or removes a machine.
- **Overview:** `status` reads one machine, the laptop unless `--machine` is given. No call
  covers every machine, so no overview can show environments that run elsewhere.

## 0.2 Threat model per tier

The engine, the product and the commands are the same on tiers 1–3. What differs is who can
reach an environment's address, and who holds the machine.

### Tier 1 — the laptop

- **Reach:** `127.0.0.1` by default; `share` binds a company-network address after a person's
  confirmation, with a deadline, and with the shorter deadline for a `real` environment
  (`src/commands/share.ts`).
- **Trusted:** the laptop's account and its engine.
- **Way out:** `remove --data`, `doctor`.

### Tier 2 — own server, on site or at another own site

- **Reach, on site:** the server sits in the company network, so a share there has the same
  audience as a share from the laptop. Binding a company-network address with the same
  confirmation and deadline adds no audience the laptop's share does not already have.
- **The new risk:** a machine marked on-site that is in fact reachable from the internet (a
  public address, a forwarded port). The mark is the person's claim; the product cannot verify
  it. This is why an unmarked machine defaults to `rented`, and why the share shows the address
  it binds before the confirmation.
- **Reach, other own site:** reached over SSH from elsewhere; the same rule as tier 3 until a
  site-to-site network is declared. The roadmap declares none.
- **Trusted:** the server's account and root, as on any host: they can read the shipped secret
  keys and the environments' data. Only development credentials belong in a manifest's secrets.
- **Way out:** `machine uninstall <name> --data`, then `machine remove <name>`.

### Tier 3 — rented server

- **Reach:** the host's network is the internet. No `share`; the environment is reached only
  through `machine connect`, an SSH forward bound to the laptop's `127.0.0.1`. Unchanged.
- **Trusted:** the hosting company as well as the account and root: it can read the disk and
  memory. The same secret rule applies.
- **Way out:** as tier 2. The rented server itself, and its billing, stays the person's to
  cancel. The product never buys or cancels it.

### Tier 4 — cloud (later, off by default)

- **What is added:** the product creates and destroys machines, so it holds a provider token that
  can spend money.
- **Prerequisites before any adapter:** a least-privilege token held outside every store the
  secret guard does not declare; a spend cap the product enforces, on top of whatever the
  provider offers; a finder for machines a crash left behind. Owned by
  `road-to-an-environment-on-a-managed-cloud` (its 1.1).
- **Off by default:** a person turns tier 4 on in the settings; until then no surface offers it
  and nothing is created at a provider.

### Simulated machines

- **What it is:** an isolated container host on a real machine, with its own engine, network and
  volumes, that the product reaches like a separate machine. It exists to try setups: a small or
  large machine, or a tier-2 network rule, on one server.
- **What it protects:** environments on different simulated machines do not share containers,
  networks, volumes or ports. A broken environment does not take its neighbour down with it.
- **What it does not protect:** a nested container engine is **not** a VM boundary. Code that
  escapes its container can reach the host's kernel, and through it every simulated machine on
  that host. A simulated machine is for trying setups, never for isolating untrusted code. A
  nested engine usually needs a privileged outer container: that is the host's root, handed to
  whatever runs in it.
- **Mechanism, chosen before 2.1 is built:** a nested engine in a privileged container is the
  simplest, at the cost above. A lightweight VM (for example Firecracker or a KVM-backed one)
  isolates like a machine but needs hardware virtualisation on the host, which a rented VPS
  often lacks. 2.1 measures what `hostinger-ac` offers and records the choice here before any
  code.
- **Way out:** `machine uninstall <name> --data` removes the simulated host's engine, network and
  volumes. The real machine keeps nothing of it (2.3 verifies).

## Phase 2 — simulated machines on hostinger-ac (2026-12-13)

**Mechanism, chosen on measurement before 2.1 was built.** `hostinger-ac` is itself a KVM guest:
Ubuntu 24.04, kernel 6.8, 8 cores, 31 GiB, Docker 29.9.2, cgroup v2, **no `/dev/kvm`** (no
VT extensions in the guest) and no sysbox. A lightweight VM is therefore not available; a nested
engine in a privileged container is, and the owner approved it in session for this host.

**The person's steps**, run by the owner in their own terminal: `machine add s1 --on hostinger
--simulated --memory 4g --cpus 2`, `machine add s2 --on hostinger --simulated --memory 2g --cpus
1`, `machine install s1`, `machine install s2`. Every later step ran as an agent session.

| Check | Result |
|---|---|
| two at once | `up --for 30m --machine s1` and `--machine s2` started concurrently from one folder; both `counter.main ready at http://127.0.0.1:47100/` — the same port, each on its own machine |
| isolation | the host's engine lists only `ae-sim-s1` and `ae-sim-s2`; each inner engine lists only its own three containers and its own `ae-counter-0_redis-data` volume |
| reach | `machine connect s1 counter.main --port 47391` and `s2 … --port 47392` at once: `visits 3`, `visits 4` on s1, `visits 2` on s2 — separate data |
| limits | inside the containers `memory.max` is 4294967296 and 2147483648; `up --json`'s accepted line reports the engine's memory as 4096 MiB on s1 and 2048 MiB on s2, not the host's 31 GiB; `machine list --reach` reads 4096 and 2048 MiB |
| clocks | cron runs in both; the sweep line `… sweep --json … # agent-environment sweep` is in root's crontab |
| one overview | `status --all-machines` lists hostinger's parked `counter.main` and the four environments on s1 and s2, each with its machine, and labels each warning with its machine |

**Defects the real path found, fixed in the same change:**

- **The Git push of the trees** refused the `ext::` URL twice. First, `-c url.<url>.insteadOf` is
  not a valid config key when the URL holds spaces, so the guard now applies to ssh URLs only.
  Second, `runGit`'s fixed `GIT_ALLOW_PROTOCOL` list excludes `ext`; `ext` is now added for that
  one push only (`alsoProtocol`), never to the default list.
- **The inner engine measured 0 B per container.** Its root cgroup handed down only `cpuset cpu
  pids`, so the machine verdict could never hold. The image (`ae-sim-base:2`) now starts like the
  official docker:dind entrypoint: it moves itself into a child group and hands every controller
  down. A throwaway privileged container from `ae-sim-base:2` with a volume measured a nested
  container at 352 KiB where `:1` read 0 B, and was removed without a trace. s1 and s2 still ran
  `:1`; a simulated machine added from now on runs `:2`.
- **`machine list --reach`** read `/proc/meminfo` (the host's memory). It now takes the cgroup's
  `memory.max` when that is smaller.
- **Warnings** in the human `status --all-machines` text now name their machine.

**2.3 — the way out, run by the owner:** `machine uninstall s1 --data`, `machine uninstall s2
--data`, `machine remove s1`, `machine remove s2`. Afterwards the host's engine listed no
`ae-sim-` container, network or volume and nothing carrying the label
`dev.event4u.environment.simulated`; the laptop's `machines.json` holds `hostinger` only. One gap
the run showed: the base images `ae-sim-base:1` and `:2` stayed. The destroy script now removes
every `ae-sim-base:*` image when the last simulated machine on a host goes; the two left by this
run were removed with the same commands, and the host now holds no `ae-sim-base`, `ubuntu` or
`alpine` image.
