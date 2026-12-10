/**
 * The one rule for an answer line in a match's `defence-<side>.md` (agent-config
 * bracket/roles.ts asks for `ATTACK n: CONCEDE|REBUT`), shared by the CLI's counts
 * (src/bracket.ts) and the board's text (gui/src/v3/board/exchange.ts). Pure, no
 * node: imports, so the window can import it.
 *
 * Accepted: optional leading `#`, `*`, `>`, `_`, `-` marks and spaces; `ATTACK <n>` (optionally
 * closed by `*` / `_` marks); then `:` or `.`; then optional `*` / `_` marks (and spaces) around the token
 * `CONCEDE` or `REBUT`, which must end there (`REBUTTAL` is not an answer).
 * Group 1: the attack number; group 2: the token.
 */
export const ANSWER_LINE = /^[ \t#*>_-]*ATTACK[ \t]+(\d+)[ \t*_]*[:.][ \t*_]*(CONCEDE|REBUT)[*_]*(?![A-Za-z0-9_])/i;
