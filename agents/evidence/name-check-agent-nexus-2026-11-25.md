# Name check: "Agent Nexus", 2026-11-25

> **Asked by:** owner, 2026-11-25: "Agent Nexus als Name, mach die Markenprüfung".
> **Scope:** web search for existing use, npm registry lookup, a targeted lookup
> of the strongest prior "Nexus" mark in developer tooling. **Not** a register
> search: no DPMA, EUIPO eSearch, TMview or WIPO Global Brand Database query was
> run (no access from this session). Not legal advice.

## Findings

| Check | Result | Source |
|---|---|---|
| npm `agent-nexus` (unscoped) | **Taken.** v1.0.9, "The central hub where your AI agents connect. Multi-terminal Claude Code agent communication via MCP." Same audience as ours. | `npm view agent-nexus` |
| npm `@agent-nexus/*` scope | **Taken.** `@agent-nexus/sdk`, `@agent-nexus/cli` for an "AI agent platform". | pkgstats.com |
| Domain `agentnexus.dev` | In use: "AI governance and control for the enterprise". | agentnexus.dev |
| Domain `agentnexus.app` | In use: registry of APIs/MCP servers/CLIs for agents. | web search |
| Product "Agent Nexus" | Zeplyn's agentic AI layer for wealth advisors, launched publicly. | wealthmanagement.com |
| Product "AgentNexus" | agtnx.ai, commercial build-and-deploy agent platform with a CLI. | agtnx.ai |
| GitHub `agent-nexus` | dtkmn/agent-nexus: multi-agent orchestration hub. Several further "Nexus" agent repos (cxbxmxcx/Nexus, nexus-research-lab/nexus with a `claude` backend). | github.com |
| Prior mark "NEXUS" in dev tooling | Sonatype holds US registrations SONATYPE NEXUS (goods: software development tools) and NEXUS REPOSITORY (Reg. 5610037). EU status not verified. | trademarks.justia.com, gleanmark.com |

## Assessment

- Identical name, same goods (software for AI coding agents, classes 9/42),
  same audience: at least four active users of "Agent Nexus"/"AgentNexus", one
  of them a Claude-Code multi-agent tool on the exact npm name we would want.
- "Nexus" alone is a crowded and partly registered term in developer software.
- Even if no register entry blocks it, the npm name, the scope and both obvious
  domains are gone, and search findability is poor.

**Verdict:** not recommended as public name. Usable only as internal working
title. A register search (DPMA, EUIPO, WIPO) is still owed for any name that is
chosen; this check only shows that "Agent Nexus" already fails before that step.

> **Not legal advice.** AI-generated research summary for informational
> purposes. Consult a trademark attorney before relying on any name.

## Owner decision after this check (2026-11-25)

"1 - aber agent nexus bleibt fallback": search for a new name; **Agent Nexus
stays the fallback** if no candidate holds.

## Candidate screen, round 1 and 2

Method: `npm view agent-<x>` (unscoped), web search for the exact phrase in the
AI-agent space, `dig NS` for `.com/.dev/.app`. Combined OR-queries can miss
hits; a "clean" row is a screen, not a clearance. No register search.

| Candidate | npm | Existing use in the AI-agent space | Domains com/dev/app | Screen |
|---|---|---|---|---|
| Agent Deck | free | asheshgoplani/agent-deck (tmux session manager for Claude Code), Mac app of the same name | – | out |
| Agent Cockpit | free | Agent Cockpit (Product Hunt): dashboard over Claude Code hooks | – | out |
| Agent Baton | free | davegerson/agent-baton: multi-agent orchestration for Claude Code; Baton, batonhq | – | out |
| Agent Harbor | free | Agent Harbor: orchestration layer for coding agents; Harbor eval framework | – | out |
| Agent Yard | free | agentyard.dev: agent-only codebase | – | out |
| Agent Loom | free | several "Loom" agent frameworks + desktop agent workspace | – | out |
| Agent Hangar | free | Hangar: team view of coding agents | – | weak |
| Agent Atelier | free | Atelier "3D workshop for AI coding agents", AtelierCode | – | weak |
| Agent Depot | free | Depot (CI company) runs hosted coding agents | – | weak |
| Agent Quay | free | none found; "Quay" is Red Hat's container registry (dev tooling) | – | weak |
| Agent Lantern | free | Lantern agents (marketing), Lantern agent runtime | – | weak |
| Agent Helm / Conductor / Relay / Console / Forge / Workbench / Junction / Signal / Interlock | taken | – | – | out |
| **Agent Stellwerk** | free | none found | all three free | **clean** |
| **Agent Kontor** | free | none found | all three free | **clean** |
| **Agent Roundhouse** | free | none found | all three free | **clean** |
| **Agent Signalbox** | free | none found | .com taken, .dev/.app free | clean |
| **Agent Terminus** | free | none found | .com taken, .dev/.app free | clean |
| **Agent Galley** | free | none found | .com taken, .dev/.app free | clean |

Railway family (own analysis): Switch = Weiche; Stellwerk / Signalbox =
the place where the switches are set; Roundhouse = the depot where engines
are turned and serviced. This mirrors "Switch is part of Nexus" (D).

Every clean row still owes a DPMA / EUIPO / WIPO register search, classes 9/42,
before public use.

## Final owner decision (2026-11-25)

"Wir bleiben bei agent nexus": **Agent Nexus** is the name, against the
findings above. Identity: npm `@event4u/agent-nexus` (free on 2026-11-25),
bundle id `com.event4u.agent-nexus`. Open residual: register search before the
first public release.
