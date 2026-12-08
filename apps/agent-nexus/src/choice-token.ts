/**
 * The one shape a model or thinking level may have wherever Agent Nexus takes
 * one: a plain start (src/start-choice.ts), a swarm member and a saved line-up
 * (src/swarm-plan.ts, src/swarm-lineups.ts), and what swarms.json keeps. A model
 * or level is placed on the tool's command line, so it is one word.
 */
export const PLAIN_CHOICE = /^[A-Za-z0-9][\w.:[\]-]*$/;
