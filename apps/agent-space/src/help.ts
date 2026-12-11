export const HELP = `usage: agent-space <command> [options]

Agent Space keeps the owner's notes, to-dos and project knowledge as one
Markdown file per entry, in vaults (one audience each) under the Space home:
$EVENT4U_SPACE_HOME, else ~/.event4u/space. No network, no service.

Commands
  init                              create the home and the default vault "personal"
  init --interview                  print the questions asked before a new Space is set up
  init --interview --answers <f>    print the proposed vaults, entries and index; writes nothing
       ... --confirm                write that proposal
  add --kind <k> --title <t>        add an entry; prints its id
      [--body <text> | --body-file <path|->] [--due YYYY-MM-DD]
      [--project <id> | --product <id>] [--repos <url,url>] [--link <origin#path>]
      [--zone items|shared --owner] [--by owner|agent] [--set key=value]
      [--false-positive <line>]
  list [--kind k] [--state s] [--zone z] [--project id]
       [--unhanded | --handed-to <repo>]
  show <id>                         header and body
  edit <id> [--title t] [--body text | --body-file path|-] [--set key=value]
       [--unset key] [--if-hash <sha256>] [--owner] [--false-positive <line>]
  done <id>                         mark an entry done
  drop <id>                         mark an entry dropped (the file stays)
  vault add <name>                  a new vault, its own Git repository
  vault list
  copy <id> --to <vault>            refused: copies between vaults come with publish
  hand <id> --repo <path> --as note|knowledge|todo
                                    preview a copy for <repo>/agents/tmp/; writes nothing
       ... --confirm                write the copy and its receipt
       [--if-hash <sha256>]         only while the entry is what the preview showed
       [--false-positive <line>]
  hand --undo <handoff-id>          remove the receipt, the id in the entry's handed:
                                    list, and the copy while it is unchanged
  project add <id> --title <t> [--repos <url,url>]
                                    a project entry with the id <id>, the same on every
                                    machine; again with --repos adds origins to it
  project list | show <id>
  project of --origin <url> | --repo <path>
                                    the projects of an origin and the active one, or none
  project use <id> [--repo <path>]  the active project of a checkout (default: here)
  project use --clear [--repo <path>]
  project forget <id>               remove its origins and choices from this machine's map
  project localize <id>             move an entry's repos: into this machine's map
  doctor                            check every vault; writes nothing
  settings [list]                   what agents may do on their own; every setting ships off
  settings set <key> on|off         change one; unknown keys are refused
  mcp serve                         a stdio MCP server for a host (no port, no network)
  help, --help, --version

Every command takes --vault <name> (default: personal) and --json;
hand --undo and settings take --json only; project use, of and forget take
no --vault (the map is the machine's); mcp serve takes neither.
Kinds: note, todo, project, product, knowledge.  States: open, done, dropped.

A Space file never holds a credential: every write is scanned first and
refused on a hit (exit 4). --false-positive <line> lets one named line of the
file through.

hand writes only to a place the repository's Git ignores and does not
track (add agents/tmp/ to .gitignore). Each hand has an id and a receipt on
this machine in <home>/handoffs/<handoff-id>.json; the original stays in
Space, and the same command twice makes no second copy.

Settings live in <home>/settings.json, outside every vault. Two keys, both off:
mcp.agent_write: agents may add notes and to-dos to items/ of the default
vault through mcp serve. projects.origins_travel: project origins (repos:) go
into the project entry, so they travel with the vault; off keeps them in
<home>/projects.json on this machine. Turn one off with
agent-space settings set <key> off, or delete the file.

A project's origins and each checkout's choice of an active project live in
<home>/projects.json, outside every vault and never in the checkout. An origin
in several projects has active: none until the owner runs project use. A
project id names one project across every vault; con, aux, nul, prn, com0-9,
lpt0-9 and none are no project ids. --repos belongs to project entries only.

mcp serve offers space_list and space_read: only the entries handed to the
repository the server runs in, as handed. space_add is offered only while
mcp.agent_write is on; it never deletes, edits, hands or writes to shared/.
An agent with a shell reads the Space files directly; these are delivery
rules, not secrecy.

Exit codes: 0 ok · 1 doctor findings or not found · 2 usage or refused input
· 3 the entry changed since it was read · 4 refused by the secret guard

Remove the MCP server: delete its entry from the host's MCP config.
Remove everything: agent-space hand --undo <id> for each receipt in
<home>/handoffs/ (it removes the copies in repositories), then
rm -rf "$EVENT4U_SPACE_HOME" (default ~/.event4u/space; handoffs/ and
projects.json go with it),
then npm uninstall -g @event4u/agent-space.
`;
