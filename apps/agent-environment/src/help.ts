export const HELP = `usage: agent-environment <command> [options]   (alias: agent-env)

Agent Environment starts running copies of a project, one per tree, side by
side: each with its own data, one address and a lifetime. The project's
Compose files stay the description of its services; agent-environment.yml
says what Compose cannot. State lives in the Environment home:
$EVENT4U_ENVIRONMENT_HOME, else ~/.event4u/environment. No network, no service.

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
  help, --help, --version

Every command takes --json: one JSON answer with "contract": 1.
Without --manifest, plan and doctor read ./agent-environment.yml; doctor
without a manifest reads the Compose files of each --repo (default: here).

agent-environment.yml never holds a secret value: secrets are key names, read
from the main checkout's .env when an environment starts. Writes are scanned
and refused on a hit (exit 4); --false-positive <line> lets one named line of
the proposal through.

Exit codes: 0 ok · 1 doctor findings or not found · 2 usage or refused input
· 3 the home is busy · 4 refused by the secret guard

Remove everything: rm -rf "$EVENT4U_ENVIRONMENT_HOME" (default
~/.event4u/environment), delete agent-environment.yml where init --write put it,
then npm uninstall -g @event4u/agent-environment.
`;
