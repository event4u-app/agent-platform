export const HELP = `usage: agent-environment <command> [options]    (alias: agent-env)

Agent Environment starts a running copy of a project for one tree: its own
Compose project, its own database and one gateway on one port of this machine
(127.0.0.1). Eight can run side by side. The home is $EVENT4U_ENVIRONMENT_HOME,
else ~/.event4u/environment. It reads no store of Agent Nexus.

An environment is the pair (project, tree), named <project>.<tree>; the main
checkouts are the tree main. Its manifest, agent-environment.yml, lives in the
project's environment repository (<main>-environment beside the main
checkout), else in the main checkout.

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
                       the same environment follows the running one
  start [<env>]        start a stopped environment again (same slot, address, data)
  stop [<env>]         stop it; slot, data and address stay
  remove [<env>] [--data]
                       remove containers, networks, gateway and rendered files;
                       volumes, databases and the slot stay unless --data
  status [<env>] [--services]
                       every environment, or one with its parts and probed links
  url [<env>]          the address of an environment
  logs [<env>] [<service>] [--tail <n>]
  doctor               what in the Compose files keeps environments from running
                       side by side, and what on the engine this product does not
                       own; deletes nothing
  sweep                stop what is past its lifetime, remove what is past its
                       retention; runs before every other command too
  switch [<env>] <name> <value>
                       set a switch (on|off), a part with its own stack
                       (off|shared|own) or a dev server (built|watch); on a
                       running environment only the parts whose values changed
                       are recreated; an impossible selection is refused with
                       its reason
  reset [<env>]        replace the environment's databases with a fresh copy of
                       the template (built again first when the seed changed)
  caches [--remove]    the shared download caches (npm, pnpm, yarn, composer)
                       every environment installs from; --remove removes them
  help, --help, --version

Options
  --manifest <file>    the manifest (default: found from this folder)
  --tree <name>        the tree name (default: the .worktrees/<name> this folder
                       is in, else main)
  --tree <repo>=<dir>  run one repository from <dir> (repeatable); else the tree of
                       that name under <repo>/.worktrees/, else its main checkout
  --for <d>            the lifetime: 30m, 8h, 7d, an ISO time, or never
  --switch <name>=<value>
                       up and plan: a switch's state from this start on
                       (repeatable); else the manifest's default, and a dev
                       server watches only when the tree changed its paths
  --json               the contract (docs/contracts/environment.md); up prints
                       one JSON line per event

Lifetime: --for, else the manifest's lifetime:, else the global setting, else
8h. When it runs out the environment is stopped and kept; 7 days later it is
removed with its data. Values resolved at start stay until changed.

A person's act (a terminal with no agent marker): up --for never,
remove --data and reset. Stopping and switching are open to everyone.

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

Remove everything: agent-environment remove <env> --data for each environment
(agent-environment status lists them), then rm -rf "$EVENT4U_ENVIRONMENT_HOME"
(default ~/.event4u/environment), then npm uninstall -g @event4u/agent-environment.
`;
