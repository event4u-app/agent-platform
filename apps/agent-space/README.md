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
agent-space doctor                                  # mechanical checks, writes nothing
agent-space init --interview                        # the questions before a new Space is set up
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

No Space file holds a credential: every write is scanned first and refused on a hit
(exit 4). Write down where a credential lives, never the credential.

## Limits

1. An agent with a shell in your account reads that account's files, the Space home
   included.
2. The detector misses a password without a format and without a keyword nearby.
3. What was pushed cannot be recalled; a leaked credential is rotated.
4. A Git host's push protection depends on the plan and can be bypassed by a member.

## Remove everything

Space writes nothing outside its home: no service, no login item, no host config.

```bash
rm -rf "${EVENT4U_SPACE_HOME:-$HOME/.event4u/space}"   # every vault, entry and index
npm uninstall -g @event4u/agent-space
```

On Windows: `Remove-Item -Recurse -Force "$env:USERPROFILE\.event4u\space"`.
