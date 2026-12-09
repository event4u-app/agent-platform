# Non-goals

agent-nexus earns trust by what it refuses to do. Its whole mechanism is
"set an environment variable and get out of the way" — every item below
would break that promise, so it is out of scope permanently, not merely
unscheduled. Each entry names the concrete alternative this ecosystem
offers instead.

## No prompt compression (filler-stripping rewriters¹)

Heuristically stripping "filler" from prompts in the transport path can
delete meaning-bearing hedges and qualifiers, and it competes with doing
token economy at the source. **Instead:** [agent-config](https://github.com/event4u-app/agent-config)
manages what agents load per request (thin, deterministic, verifiable),
and [rtk](https://github.com/rtk-ai/rtk) (third-party, Apache-2.0)
filters *tool output* — not prompts — where you opt in.

¹ The class is named after one such tool: `ENC1:pQyZX4Q5N/ZEy303AeLzMH1cOl2kOkvdtVPrxVZlkrruqfqFSs7JxQS4InQuB5rHbSAU91EdRQdehuWlhakQN2Fe9QngwrQ=`
— read with `node scripts/link-crypto.mjs decrypt --value '<token>'`.

## No MITM proxy, no TLS interception

agent-nexus never sits in your traffic. No root CA, no cert
installation, no sudo, no request rewriting. **Instead:** per-profile
`CLAUDE_CONFIG_DIR` isolation — the provider CLI talks to its vendor
directly, unmodified.

## No client fingerprinting or impersonation

agent-nexus never masquerades as another client, never reconstructs
vendor billing fingerprints, and never scrubs identifying headers.
**Instead:** each profile is a real, independently logged-in account
using the vendor's own client.

## No provider free-tier pooling

Aggregating free tiers across providers whose terms prohibit proxy/relay
use is a ToS minefield that shifts risk onto the user. **Instead:**
agent-nexus works with *your own* accounts — the ones you already pay
for and are entitled to use. It only chooses which of them a new session
starts on, and it changes a running session's account only when you
confirm it.

## No request-level routing

Routing individual requests between providers requires intercepting
them (see MITM above). **Instead:** agent-nexus's honest form of
routing is account-level and explicit. The background daemon
(`src/daemon.ts`) never switches anything on its own: with the opt-in,
default-off near-limit notifications it *notifies* you and *suggests* the
account with the most headroom; on Codex it tells you when a banked reset
is available and redeems one only if you turned on `auto-reset` (default
off) — a reset credit of your own account, at most once per reset cycle. A new session can be placed by a
folder rule, including a rule that points at a pool you created yourself
(`agent-nexus pool`), which picks the member with the most fresh headroom
and says why (`agent-nexus dir --json`). Without a folder rule, a new session is balanced across your enabled
accounts the same way. Both picks read cached usage only (the background
service refreshes every enabled account every 5 minutes); usage older than
10 minutes is not trusted. A pool never leaves the pool: with no fresh member
it still takes a usable member, and it refuses the start when it has none. A
plain start with no fresh numbers uses your preferred account. Own profiles
only, no traffic touched, and a running session changes its account only when
you confirm it. The same holds for the pace suggestion (`agent-nexus pace`,
default on): when one account would run out well before its reset while
another would let room expire, the service opens a switch request and asks —
it never moves the session itself.

## No holding, brokering or forwarding of logins

Claude Code's legal page forbids third parties to collect, store or
intermediate Claude.ai credentials or session tokens. agent-nexus keeps
logins where each provider puts them: every profile signs in through the
provider's own login flow, and the login lives in that provider's own store
for that profile (the OS keychain entry Claude Code derives for the profile's
`CLAUDE_CONFIG_DIR`, or the provider's own file). Refreshing a login is left
to the provider's CLI ([ADR-004](docs/adr/ADR-004-delegate-token-refresh-to-claude-code.md)).

Two commands write a credential store, both on your explicit request and only
on this machine: `agent-nexus import` seeds a new profile from a login you
already have, and `agent-nexus rebind` moves a running session to another of
your own accounts ([ADR-003](docs/adr/ADR-003-narrow-credential-store-read-only-invariant-for-rebind.md)).
What never happens: a token leaves the machine, a request is proxied or
replayed, or one account's login is used to serve another account's session
without you choosing it. This describes what the code does; it is not legal
advice.

## No server outside your own network, no relay without end-to-end encryption

agent-nexus ships a CLI (zero runtime dependencies) and an optional
desktop app that is a thin client of the CLI's `--json` contract. It does
not grow a hosted dashboard, and nothing it runs is reachable from outside
your own network. Reaching your sessions from elsewhere comes in stages,
each off until you turn it on: Claude Remote Control (Anthropic's own
channel, which Claude opens outbound) and your own SSH login
(`ssh <host> agent-nexus remote rpc`). Neither makes agent-nexus listen on
a port. Your own devices (Siri, Home Assistant) come in through the same SSH
login, one key per device whose door names what it may do; a door may start
a session only in a project you registered for it, and production targets,
unregistered projects and elevated modes each stay off until you turn them
on (docs/contracts/remote.md). No remote path changes a permission mode,
model, setting, agent or account, turns on "always allow" or ends a session.
A relay that carries your sessions over the internet will only exist
with end-to-end encryption and a relay you can host yourself. **Instead:**
the app renders what the CLI already knows; for agent governance surfaces,
agent-config's own local UI is embedded via its documented contract rather
than rebuilt.

## No clipboard service: no sync, no account, no network listener

The clips and bar area is not on by default, not in Agent Switch, and never
grows an account, a cloud sync or a network listener; a standalone product
is decided separately, not assumed here. **Instead:** clips stay on your
machine; reaching another of your machines will only ever go over your own
SSH login, like `remote rpc` above.
