/** English copy — `conversation` namespace: a conversation that keeps its history across a context clear
 *  (road-to-a-window-that-keeps-its-conversation). Keys are "conversation.<name>"; plurals use _one / _other. */
export const conversation = {
  "conversation.cleared": "Context cleared here — the agent does not have what is above",
  "conversation.cleared.tip": "The messages above stay for you to read; the agent starts again from here",
  "conversation.carry.handoff": "handoff",
  "conversation.carry.note": "note",
  "conversation.carry.none": "nothing",
  "conversation.carry.pins_one": "{count} pinned message",
  "conversation.carry.pins_other": "{count} pinned messages",
  "conversation.carry.automatic": "automatically",
  "conversation.carry.line": "Carried over: {what}",
  "conversation.partMissing": "An earlier part is no longer on disk",
  "conversation.partMissing.tip": "Its transcript was removed, so the history above starts later than the conversation did",
  "conversation.info.label": "Context cleared",
  "conversation.info.cleared_one": "once",
  "conversation.info.cleared_other": "{count} times",
} as const;
