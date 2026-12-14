export const HELP = `usage: agent-environment <command> [options]    (alias: agent-env)

Agent Environment starts a running copy of a project for one tree: its own
Compose project, its own database and one gateway on one port of this machine
(127.0.0.1). Eight can run side by side. The home is $EVENT4U_ENVIRONMENT_HOME,
else ~/.event4u/environment. It reads no store of Agent Nexus.

An environment is the pair (project, tree), named <project>.<tree>; the main
checkouts are the tree main. Its manifest, agent-environment.yml, lives in the
project's environment repository (the folder above whose agent-environment.yml
has a project section, else <main>-environment beside the main checkout), else
in the main checkout. A project that carries none runs from a profile: a
manifest kept outside every repository that the home maps the folder to
(profile set). The project section lists the member repositories; setup
clones them below the environment repository.

Commands
  init [--out <dir|file>] [--force] [--print]
                       read the project's Compose files, env templates, package
                       manifests and development-container file (runs nothing);
                       write a proposed agent-environment.yml with the source of
                       every line and what it could not decide
  plan [--for <d>]     what up would start: names, port, tree or checkout per
                       repository, lifetime; writes nothing
  up [--for <d>] [--detach]
                       start (or update) the environment of this folder; prints an
                       operation id at once, then its progress; a second up for
                       the same environment follows the running one. Before a
                       start it reads the machine verdict and the engine's memory:
                       an agent's start is refused (exit 3) when they hold, a
                       person's starts and names what would have held it. A
                       start in a tree Agent Nexus is removing is refused (exit 3).
                       A start that was cut off is continued from its record:
                       same slot, no database copied twice, a cut-off copy
                       checked before it is kept or made again; a docker
                       command it left running is waited for, never run
                       beside (refused past the time it was given)
  start [<env>]        start a stopped environment again (same slot, address, data)
  stop [<env>]         stop it; slot, data and address stay
  remove [<env>] [--data]
                       remove containers, networks, gateway and rendered files;
                       volumes, databases and the slot stay unless --data
  status [<env>] [--services] [--tree <name> [--project <id>]]
                       every environment, or one with its parts and probed links;
                       --tree (and --project) lists only that tree's
  url [<env>]          the address of an environment
  logs [<env>] [<service>] [--tail <n>]
  actions [<env>]      the named actions of an environment (the manifest's
                       actions: and the built-in logs and shell) and its address;
                       reads only
  run [<env>] <action> [<service>]
                       run a named action in the environment's containers
                       (compose exec, or run --rm for mode: run); exits with the
                       action's code, --json adds its output; only logs and shell
                       take a service; shell needs a terminal. Agent Environment
                       writes nothing into the tree for it. --probe-writes runs a
                       declared action once in a new container against copies of
                       the trees and lists every write it makes there, with its
                       answer (a volume, a mounted file, or a named limit)
  doctor               what in the Compose files keeps environments from running
                       side by side, and what on the engine this product does not
                       own; deletes nothing. --collisions reads only the
                       check for an alias two Compose projects (or a container
                       started by hand) answer to on one network
  sweep                stop what is past its lifetime, remove what is past its
                       retention; rebuild a lost state file from the engine's
                       labels; runs before every other command too
  share [<env>] [--for <d>] [--interface <name|address>]
                       open it to the network: the gateway also listens on one
                       interface's address, behind a new credential printed
                       once, until the share clock ends (2h; 30m for real
                       data; never past the lifetime). Plain HTTP
  share [<env>] --preview [--for <d>] [--interface <name|address>]
                       the facts a share would have: data class, the resolved
                       address and the absolute deadline; any caller, changes
                       nothing, no sweep
  share [<env>] --for <ISO> --interface <address> --from-window
                       the act a window confirmed: its one-time proof (token in
                       $AGENT_ENVIRONMENT_SHARE_CONFIRM) replaces the typed name
  unshare [<env>]      back to 127.0.0.1 only; the credential is deleted
  lifetime [<env>] [--for <d>] [--extend <d>] [--keep <d>] [--share-for <d>]
                       the three clocks with their source and deadline; --for
                       sets the lifetime, --extend moves the running deadline,
                       --keep sets the retention, --share-for the share;
                       --share-for with --preview (the facts of a lengthening)
                       or --from-window (a window's proof, --share-for <ISO>),
                       alone and only while shared
  settings [get <key> | set <key> <value> | unset <key>]
                       the global defaults clock.lifetime, clock.retention,
                       clock.share, clock.warning, ports.base and slots.max; a
                       change reaches only environments started afterwards
  mcp serve [--read-only]
                       the MCP server for agents (stdio); --read-only serves
                       plan, status, url, logs and actions alone and changes
                       nothing
  switch [<env>] <name> <value>
                       set a switch (on|off), a part with its own stack
                       (off|shared|own) or a dev server (built|watch); on a
                       running environment only the parts whose values changed
                       are recreated; an impossible selection is refused with
                       its reason
  reset [<env>]        replace the environment's databases with a fresh copy of
                       the template (built again first when the seed changed)
  repair [<env>] <service>
                       recreate one part of a running environment by name; the
                       other parts, the databases and the volumes stay and nothing
                       is seeded again; then its links and checks are read again
  caches [--remove]    the shared download caches (npm, pnpm, yarn, composer)
                       every environment installs from; --remove removes them
  whoami               whether this caller counts as a person here, and why
  home                 where the home is and every store in it, with its delete path
  project [--dir <dir>]
                       find the environment repository above this folder (past
                       each member's .git) and list its members with their state;
                       reads only
  project init [--repo [<name>=]<dir>]... [--name <id>] [--write [--into <dir>]]
               [--false-positive <line>]...
                       propose a project section from a folder of checkouts,
                       their remotes and branches; runs nothing; --write writes
                       it, never over an existing file
  project init --update [--repo [<name>=]<dir>]... [--into <dir>]
               [--write --expect <version>] [--false-positive <line>]...
                       show the members an existing file does not list and
                       what differs on disk; --write adds them at the version
                       shown, keeping the rest of the file as written
  project pin [--dir <dir>]
                       pin the environment repository's folder (device and
                       inode); a read then refuses another folder at its path;
                       setup pins on its first run; re-pinning after a move is
                       a person's act
  project unpin [--dir <dir>]
                       remove that pin (a person's act)
  profile list         the folders the home maps to a manifest kept outside the
                       project, and which one applies here
  profile set <manifest> [--folder <dir>]
                       run <dir> (default: this folder) and every folder below
                       it from <manifest>, a file with this machine's paths;
                       the most specific folder wins; a manifest in the folder
                       itself, and --manifest, still win
  profile unset [--folder <dir>]
                       remove that mapping; the manifest file stays
  setup [--dir <dir>] [--with <member>]...
                       clone every missing member at its place, fetch clean
                       present ones; never touches a member with changes; an
                       optional member only with --with; pins the repository
                       on its first run
  setup --undo [--dir <dir>]
                       remove only what setup cloned, and only members with
                       nothing local; names every member it keeps
  machine add <name> --ssh <alias> [--tier own-site|own-remote|rented]
                       another machine (a Linux host) reached over your own SSH:
                       <alias> is a Host of your SSH configuration; nothing of
                       the credential is stored (a person's act). The tier says
                       where it stands: own-site (your company network: share
                       works there as here), own-remote or rented (the
                       internet: reach it with machine connect); default rented
  machine add <name> --on <machine> --simulated [--memory <4g>] [--cpus <2>]
                       a simulated machine on a real one: a privileged container
                       with its own engine, network and volume, to try setups;
                       it isolates environments from each other, not from the
                       host (a person's act: it holds the host's root)
  machine install <name>
                       Node.js (pinned, checksum checked) and this package on the
                       machine, and a sweep every minute from its crontab, so its
                       clocks hold while this laptop sleeps (a person's act)
  machine list [--reach]
                       the machines, their tier and what install found there;
                       --reach also asks each one, names one that does not
                       answer, and gives its memory
  machine connect <name> [<env>] [--port <n>]
                       reach an environment of the machine: an SSH port forward
                       to 127.0.0.1, until Ctrl-C
  machine uninstall <name> [--data]
                       remove the machine's runtime, sweep line and home; its
                       environments first with --data (a person's act)
  machine remove <name> [--force]
                       forget the machine here (after uninstall, or --force)
  help, --help, --version

Options
  --manifest <file>    the manifest (default: found from this folder)
  --tree <name>        the tree name (default: the .worktrees/<name> this folder
                       is in, else main)
  --tree <repo>=<dir>  run one repository from <dir> (repeatable); else the tree of
                       that name under <repo>/.worktrees/, else its main checkout
  --for <d>            the lifetime: 30m, 8h, 7d, an ISO time, or never
  --read-only          plan, status, url, logs, actions: change nothing, not even what
                       sweep would enforce (for a reviewer)
  --all-machines       status: this machine's environments and every installed
                       machine's, each labelled with its machine; a machine
                       that does not answer is named
  --surface <name>     status: a window or tray that shows the warnings; while
                       one read status in the last 3 minutes, no notification
  --switch <name>=<value>
                       up and plan: a switch's state from this start on
                       (repeatable); else the manifest's default, and a dev
                       server watches only when the tree changed its paths
  --machine <name>     run the command on that machine instead: plan, up, start,
                       stop, remove, status, url, logs, lifetime, settings,
                       doctor, sweep, unshare, switch, reset, caches, whoami,
                       home, actions, run (never shell). From a project folder
                       its trees go first, by Git (one snapshot commit each, no
                       history, uncommitted and untracked work included, a .env
                       never), with the secret keys the manifest names on
                       standard input. A profile outside Git goes as a package:
                       its repositories by name, their paths relative to the
                       trees sent; the machine compares it with the trees before
                       it writes. share runs
                       only on an own-site machine (an own-remote or rented
                       host's network is the internet). --machine local is
                       this machine. Without --machine, the commands on an
                       environment run on the setting machine.default
  --json               the contract (docs/contracts/environment.md); up prints
                       one JSON line per event

Lifetime: --for, else the manifest's lifetime:, else the global setting, else
8h. When it runs out the environment is stopped and kept; 7 days later it is
removed with its data. Values resolved at start stay until changed. Clocks
count wall time, also while the machine sleeps. 15 minutes before a clock
strikes, status --json carries a warning; with no surface open the supervisor
sends a notification. The supervisor runs while an environment runs and exits
with the last one.

A person's act (no agent marker, no agent program among the parents): a lifetime, retention, share
or default of never; re-pinning or unpinning an environment repository; a
lifetime past the manifest's lifetime.maximum; an agent's second extension when there is no maximum, or one longer than the
default lifetime; remove --data; reset; share (every data class; data of class
real, declared or derived, also asks to type the environment's name, or a
window's one-time confirmation), and keeping a running share open longer. Stopping, switching and unshare are open
to everyone.

Data: a database per environment in one shared server, copied from a template
built once from the seed and again when its inputs change; MySQL and MariaDB copy
table by table on the server (dump and restore when the template holds views,
routines or triggers). Every environment says whether its data is synthetic or
real. Queue keys get the environment's own prefix, mail goes to its catcher, and
outbound keys point at a catcher or are blocked.

Secrets: the manifest names keys; they are read from the main checkout's .env by
this process and written only to the rendered env files in the home. No other
file of the home holds a secret: every write is scanned and refused on a hit
(exit 4).

Exit codes: 0 ok · 1 failed, not ready, not found or doctor findings · 2 usage
or refused · 3 busy (another process holds the environment) · 4 refused by the
secret guard · 5 the container engine does not answer

Remove everything: agent-environment machine uninstall <name> --data for each
machine (machine list lists them), agent-environment remove <env> --data for
each environment (agent-environment status lists them), agent-environment setup
--undo in each environment repository (a member it keeps stays in its record:
commit, push or delete it, then undo again), then rm -rf
"$EVENT4U_ENVIRONMENT_HOME" (default ~/.event4u/environment), then npm
uninstall -g @event4u/agent-environment.
`;
