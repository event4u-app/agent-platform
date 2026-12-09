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
  show <id>                         header and body
  edit <id> [--title t] [--body text | --body-file path|-] [--set key=value]
       [--unset key] [--if-hash <sha256>] [--owner] [--false-positive <line>]
  done <id>                         mark an entry done
  drop <id>                         mark an entry dropped (the file stays)
  vault add <name>                  a new vault, its own Git repository
  vault list
  copy <id> --to <vault>            refused: copies between vaults come with publish
  doctor                            check every vault; writes nothing
  help, --help, --version

Every command takes --vault <name> (default: personal) and --json.
Kinds: note, todo, project, product, knowledge.  States: open, done, dropped.

A Space file never holds a credential: every write is scanned first and
refused on a hit (exit 4). --false-positive <line> lets one named line of the
file through.

Exit codes: 0 ok · 1 doctor findings or not found · 2 usage or refused input
· 3 the entry changed since it was read · 4 refused by the secret guard

Remove everything: rm -rf "$EVENT4U_SPACE_HOME" (default ~/.event4u/space),
then npm uninstall -g @event4u/agent-space.
`;
