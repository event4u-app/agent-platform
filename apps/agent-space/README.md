# Agent Space

The owner's own memory for agent work: notes, to-dos, things filed from chats and
the owner's knowledge about projects, as one Markdown file per entry. A headless
command-line tool; Agent Nexus is its only graphical surface. No network, no
service, no port.

The format and the `--json` contract are in
[`docs/contracts/space-items.md`](docs/contracts/space-items.md).

## Commands

```bash
agent-space init                                    # the home and the vault "personal"
agent-space add --kind todo --title "Renew the domain" --due 2026-12-20
agent-space list --state open
agent-space show <id>
agent-space edit <id> --title "…" --set key=value
agent-space done <id>
agent-space drop <id>                               # marks it dropped, keeps the file
agent-space vault add work                          # a second audience, its own Git repository
agent-space vault list
agent-space hand <id> --repo ~/src/widget --as knowledge   # preview a copy for its agents/tmp/
agent-space hand <id> --repo ~/src/widget --as knowledge --confirm --if-hash <entry_hash>
agent-space hand --undo <handoff-id>                # the way back
agent-space list --unhanded                         # or --handed-to <repo>
agent-space project add acme-widget --title Widget --repos git@github.com:Acme/widget.git
agent-space project of --repo ~/src/widget          # the project of a checkout, or active: none
agent-space project use acme-widget --repo ~/src/widget   # pick one when an origin is in several
agent-space doctor                                  # mechanical checks, writes nothing
agent-space init --interview                        # the questions before a new Space is set up
agent-space settings                                # what agents may do on their own (all off)
agent-space settings set mcp.agent_write on         # let agents add notes through mcp serve
agent-space mcp serve                               # the stdio MCP server a host starts
agent-space help
```

Every command takes `--vault <name>` and `--json`. Kinds: note, todo, project,
product, knowledge.

## Where it keeps things

`$EVENT4U_SPACE_HOME`, else `~/.event4u/space/`. The home is no Git repository; it
holds `vaults/<name>/`, each one audience and its own Git repository with
`vault.json`, `items/` (the owner's entries) and `shared/` (what the owner
released, written only with `--owner`). Folders 0700, files 0600 on macOS and
Linux, set again on every write. Who may read an entry is decided by its vault, never
by a field. The folders of the home and `vault.json` are never symlinks: one that is
is refused, and `doctor` reports it.

Two writers of one entry do not overwrite each other: an edit holds the entry's lock
(`<id>.md.lock/`) and re-checks the file right before it writes, or aborts with exit 3.

An option that takes a value never takes the next `--option` as it; write
`--title=--draft` for a value that starts with `--`. A remote whose path holds a space
after decoding (`my%20repo`) is refused in `--repos`.

A project is keyed by an id you choose once (`project add <id>`), so it has the same
id on every machine; one id names one project across all your vaults. Its origins stay in this machine's `projects.json` in the home,
outside every vault, unless you turn `projects.origins_travel` on: then they go into
the project entry's `repos:` and travel with the vault. When an origin is in several
projects, a checkout has no active project until you pick one with `project use`
(stored in `projects.json`, never in the checkout); `project use --clear` and
`project forget <id>` take a choice or a project's origins out of the map again.
`doctor` warns when the home lies inside a Git work tree that does not ignore it.

No Space file holds a credential: every write is scanned first and refused on a hit
(exit 4). Write down where a credential lives, never the credential.

`hand` puts a copy of an entry into a repository's `agents/tmp/`, which the
repository's own `.gitignore` must ignore (your global excludes file does not count)
and Git must not track; the original stays in Space. The preview names the entry's
`entry_hash`; `--confirm --if-hash <entry_hash>` writes only while the entry is still
what you previewed (exit 3 otherwise), and Nexus always passes it. A preview whose text
holds a credential withholds the whole body. Each hand has an id and a receipt on this
machine in `handoffs/` of the home, written before the copy; the same command twice
makes no second copy and finishes a hand that stopped half-way, and `hand --undo <id>`
removes the receipt and an unchanged copy, never one behind a symlinked folder.

## Agents (MCP)

`agent-space mcp serve` is a stdio MCP server: the host starts it as a child, no port,
no network. Register it in the host's MCP config, started in the repository the agent
works in, for example in a project's `.mcp.json` (Claude Code):

```json
{ "mcpServers": { "agent-space": { "command": "agent-space", "args": ["mcp", "serve"] } } }
```

or `claude mcp add agent-space -- agent-space mcp serve`; Codex:
`[mcp_servers.agent-space]` with `command = "agent-space"` and `args = ["mcp", "serve"]`
in `~/.codex/config.toml`. To remove it, delete that entry (`claude mcp remove
agent-space`); nothing else was installed.

It offers `space_list` and `space_read`: only the entries you handed to the repository
the server runs in, and only as handed (an entry changed since the hand is not read;
undo the hand with `agent-space hand --undo <id>`, then hand it again). `space_add` lets an agent leave you a note or a to-do in `items/` of
the default vault, marked `by: agent` and `taint: agent`; it is offered only while you
turn it on with `agent-space settings set mcp.agent_write on`, and turned off again with
`… off` or by deleting `settings.json` in the home, without restarting the server.
Nothing over MCP deletes, edits, hands or touches `shared/`, and a note holding a
credential is refused.

## Limits

1. An agent with a shell in your account reads that account's files, the Space home
   included, whatever the MCP server offers.
2. The detector misses a password without a format and without a keyword nearby.
3. What was pushed cannot be recalled; a leaked credential is rotated.
4. A Git host's push protection depends on the plan and can be bypassed by a member.
5. A process in your account that swaps a repository's `agents/tmp/` for a symlink in
   the instant between hand's last check and its write (or undo's check and its
   delete) still wins; the checks narrow that window, they do not close it.

## Remove everything

Space writes nothing outside its home except the copies `hand --confirm` puts into a
repository's `agents/tmp/`, and the MCP entry you add to a host's config yourself
(delete it there): no service, no login item. Undo each hand
first (it removes the copies that did not change), then remove the home:

```bash
for f in "${EVENT4U_SPACE_HOME:-$HOME/.event4u/space}"/handoffs/*.json; do [ -e "$f" ] && agent-space hand --undo "$(basename "$f" .json)"; done
rm -rf "${EVENT4U_SPACE_HOME:-$HOME/.event4u/space}"   # every vault, entry, index, settings.json and projects.json
npm uninstall -g @event4u/agent-space
```

On Windows: `Get-ChildItem "$env:USERPROFILE\.event4u\space\handoffs\*.json" | ForEach-Object { agent-space hand --undo $_.BaseName }`,
then `Remove-Item -Recurse -Force "$env:USERPROFILE\.event4u\space"`.
