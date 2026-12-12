export const HELP = `usage: agent-environment <command> [options]   (alias: agent-env)

Agent Environment starts running copies of a project, one per tree, side by
side: each with its own data, one address and a lifetime. The project's
Compose files stay the description of its services; agent-environment.yml
says what Compose cannot. State lives in the Environment home:
$EVENT4U_ENVIRONMENT_HOME, else ~/.event4u/environment. No service; only setup
uses the network (Git, to clone and fetch the members).

Commands
  init [--repo [<role>=]<dir>]...   read the repositories (default: this folder) and
       [--name <project id>]        print a proposed agent-environment.yml: every line
                                    with the file it came from, and what init could not
                                    decide; reads Compose files, env templates, package
                                    manifests and a development-container file; runs
                                    nothing and writes nothing
       ... --write [--into <dir>]   write the proposal to <dir>/agent-environment.yml
                                    (default: the first repository); never over an
                                    existing file; --false-positive <line> as below
  plan [--manifest <file|dir>]      what up would start for the tree <name> (default:
       [--tree <name>]              main): names, slot, port, the tree or checkout each
       [--tree-dir <part>=<dir>]... part runs from, switches and the three clocks;
       [--switch <part>=on|off]...  writes nothing
       [--for <30m|8h|7d|never>]
  doctor [--manifest <file|dir>]    what keeps two environments of this project from
         [--repo <dir>]...          running side by side: fixed container names,
                                    published ports, external networks, absolute host
                                    paths, privileged services, variables without a
                                    source; reads only
  home                              the home and every store in it, with its delete path

Environment repository (<project>-environment: agent-environment.yml with a
project section listing the member repositories)
  project [--dir <dir>]             the environment repository this folder lies in
                                    (walking up past each member's .git), its members
                                    with their state and its modules; reads only
  project init [--repo [<name>=]<dir>]...
       [--name <project id>]        propose a project section from the checkouts in
                                    this folder (or each --repo): paths, remotes and
                                    branches read from their .git; runs nothing
       ... --write [--into <dir>]   write it to <dir>/agent-environment.yml (default:
                                    this folder); never over an existing file
  setup [--dir <dir>]               clone every missing member at its place, fetch the
        [--with <member>]...        clean present ones whose origin is the file's
                                    remote; never touches a member with changes;
                                    optional members only with --with
  setup --undo [--dir <dir>]        remove the members setup cloned, only those with
                                    nothing local (no change, untracked, ignored or
                                    hidden file, stash, commit on no remote, reflog
                                    included) and not replaced since; names every
                                    member kept and keeps its record
  help, --help, --version

Every command takes --json: one JSON answer with "contract": 1.
Without --manifest, plan and doctor read ./agent-environment.yml, else the
file of the environment repository above, when it has an environment section
(plan refuses a file with only a project section; doctor then reads this
folder's Compose files); doctor without a manifest reads the Compose files of
each --repo (default: here). init without --into writes into that environment repository, adding the
environment section to a file that has only a project section.

agent-environment.yml never holds a secret value: secrets are key names, read
from the main checkout's .env when an environment starts. Writes are scanned
and refused on a hit (exit 4); --false-positive <line> lets one named line of
the proposal through.

Exit codes: 0 ok · 1 doctor findings, a member setup could not place, or not
found · 2 usage or refused input
· 3 the home is busy · 4 refused by the secret guard

Remove everything: setup --undo in each environment repository (a member it
keeps stays in its record: commit, push or delete it yourself, then undo again),
then rm -rf "$EVENT4U_ENVIRONMENT_HOME" (default ~/.event4u/environment), delete
agent-environment.yml where init --write or project init --write put it, then
npm uninstall -g @event4u/agent-environment.
`;
