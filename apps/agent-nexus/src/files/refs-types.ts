/**
 * The plan format of find usages and safe delete (road-to-a-project-tree-that-keeps-its-references
 * R8, 3.1, 3.2). One shape for every engine: the built-in one here (./refs.ts), later
 * adapters (Phpactor, the TS service) once 0.1 measured them. Contract: docs/contracts/files.md.
 */

export type RefClass = "exact" | "loose" | "persisted" | "unresolved";

export type RefKind =
  | "php-use"
  | "php-fqcn"
  | "php-same-namespace"
  | "php-name"
  | "php-phpdoc"
  | "php-class-string"
  | "php-morph-map"
  | "ts-import"
  | "ts-reexport"
  | "ts-require"
  | "ts-dynamic-import"
  | "ts-mock"
  | "ts-barrel"
  | "path-string"
  | "file-name"
  | "ts-unresolved-import"
  | "php-dynamic-class"
  | "file-skipped"
  | "root-unreadable"
  | "deadline"
  | "limit";

export interface Ref {
  class: RefClass;
  kind: RefKind;
  /** Real path of the root the referring file is in; "" for a call-level entry (deadline, limit). */
  root: string;
  /** "/"-separated below `root`; "" when not about one file. */
  path: string;
  line?: number;
  column?: number;
  /** The line cut to 400 characters; a line holding a credential is masked (search.ts previewOf). */
  preview?: string;
  /** What matched: the specifier, the class name as written, the path. Masked when it holds a credential, cut to 400 characters. */
  text?: string;
  /** The target file it refers to, below the target root; a folder target's own path for a match on the folder. */
  target?: string;
  /** ts-barrel: the barrel's path below its root. */
  via?: string;
  /** A move of the target would have to change this line. Always false for `persisted` (stored data is shown, never edited). */
  needsEdit: boolean;
  /** Why it is unresolved or persisted (English); file content in it is masked like `text`. */
  reason?: string;
}

export interface UsagesResult {
  schema: 1;
  target: { root: string; path: string; kind: "file" | "dir"; files: number; fqcns: string[] };
  roots: { root: string; state: "searched" | "partial" | "unreadable"; reason?: string }[];
  /** exact, persisted, loose — in that order, then root order, path, line. */
  refs: Ref[];
  unresolved: Ref[];
  /** Everything found, also what the limit left out. */
  counts: { exact: number; loose: number; persisted: number; unresolved: number };
  /** Found but not returned (the limit). */
  truncated: number;
  /** Every candidate file of every root was looked at before the deadline. Never "every usage was found". */
  complete: boolean;
  timedOut: boolean;
  scannedFiles: number;
}
