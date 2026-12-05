/**
 * Session refs (road-to-one-session-behind-every-door Phase 2, S-D5): the rules
 * are the session core's (packages/agent-core, step 3.1), bundled here as
 * src/vendor/agent-core. This file keeps the import path every caller uses;
 * src/commands/session-ref.ts gathers the sessions and does what the answer says.
 */

export {
  ambiguousText,
  continueAction,
  continueArgs,
  folderSessions,
  isFullKey,
  numberedList,
  parseContinueFlags,
  pickFrom,
  resolveRef,
  type ContinueAction,
  type ContinuePick,
  type LeaseFacts,
  type RefCandidate,
  type RefContext,
  type RefResult,
  type RunningFacts,
} from "./vendor/agent-core/index.js";
