/**
 * The move preview (road-to-a-project-tree-that-keeps-its-references 4.1, preview half): find
 * usages turned into edits with `before` and `after`, grouped by repository, bound per R12.
 * Contract: docs/contracts/files.md "Move preview".
 */

import type { Gate } from "./apply-gate.js";
import type { Ref, RefClass, RefKind } from "./refs-types.js";

export type MoveEditKind = RefKind | "php-namespace" | "php-declaration";

export interface MoveEdit {
  /** 0-based, the order of `groups[].edits` flattened: what `move-apply --select/--unselect` names. */
  id: number;
  class: Exclude<RefClass, "unresolved">;
  kind: MoveEditKind;
  /** Real path of the root the file is in. */
  root: string;
  /** The file as it is now, "/"-separated below `root`. */
  path: string;
  /** Where the file is after the move, when it moves with it (the moved file, a file below a moved folder). */
  newPath?: string;
  /** 1-based; for an insert, the line it is added at the end of. */
  line: number;
  /** 1-based, in UTF-16 code units of the line (an insert: one past the line's end). */
  column: number;
  /** The exact text there now ("" for an insert). */
  before: string;
  /** What it becomes; null for `persisted` (stored data is shown, never edited) and for an import through a barrel. */
  after: string | null;
  /** Preselected: `exact` yes, `loose` no, `persisted` no. */
  selected: boolean;
  /** Cannot be selected (`persisted`). */
  locked: boolean;
  /** A new line (a PHP `use`) added at the end of `line`. */
  insert?: true;
  /** The line now, cut to 400 characters; masked when it holds a credential. */
  preview: string;
  /** The target file it refers to, below the from root. */
  target?: string;
  /** ts-barrel: the barrel. */
  via?: string;
  reason?: string;
}

export interface MoveGroup {
  root: string;
  /** The checkout's HEAD commit; null for a folder that is not in a repository (or has no commit yet). */
  head: string | null;
  edits: MoveEdit[];
}

export interface MoveBinding {
  /** sha256 over the touched files' content hashes, each group's HEAD, from, to and the edit list (R12). */
  hash: string;
  /**
   * What `--binding` takes: `hash`, a dot, then per item (`f` a file, `d` the moved folder, `h` a HEAD) a 6-hex
   * tag of what it is and a 6-hex tag of its state. With it a stale refusal names what changed, is new or
   * dropped out; a bare `hash` is refused without the names. Anything else is `bad-binding`.
   */
  token: string;
  /** Every file under a moved folder (git-ignored ones too), every file with an edit, every manifest read. `identity`: a credentials file, hashed by size, mtime and inode, never by its bytes. */
  files: { root: string; path: string; sha256: string; identity?: true }[];
  heads: { root: string; head: string | null }[];
}

export interface MovePlan {
  schema: 1;
  from: { root: string; path: string; kind: "file" | "dir" };
  to: { root: string; path: string };
  /** PHP: each moved class's name now and after; `to` null when it cannot be derived (with the reason). */
  fqcns: { from: string; to: string | null; reason?: string }[];
  /** The from root first, then the to root, then the other roots in the order given. */
  groups: MoveGroup[];
  /** What a move would need that the engine cannot compute, and what find usages could not decide. */
  unresolved: Ref[];
  counts: { exact: number; loose: number; persisted: number; unresolved: number };
  /** Refs find usages found but did not return (the limit): their edits are missing from the plan. */
  truncated: number;
  /** Every file was looked at and nothing was left out by the limit. Never "every usage was found". */
  complete: boolean;
  timedOut: boolean;
  binding: MoveBinding;
  /** R9's gate per language (./apply-gate.ts): whether `files move-apply` may apply this plan, and why not. */
  gate: Gate;
}
