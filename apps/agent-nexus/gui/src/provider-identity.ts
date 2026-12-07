/**
 * A provider's identity — its name and where it sorts — in one place. A view that
 * shows which provider something belongs to asks here; a view that decides what
 * to offer asks provider-capabilities.ts. Neither compares provider names.
 */

import { TOOL_LABEL } from "./vm/rules.js";

const ORDER: readonly string[] = ["claude", "codex", "antigravity", "gemini"];

/** The provider's display name; an id the app does not know is shown as itself. Pure. */
export function providerName(id: string): string {
  return Object.hasOwn(TOOL_LABEL, id) ? TOOL_LABEL[id as keyof typeof TOOL_LABEL] : id;
}

/** Sort key: the built-in providers in their fixed order, any other after them. Pure. */
export function providerRank(id: string): number {
  const i = ORDER.indexOf(id);
  return i < 0 ? ORDER.length : i;
}

/** `items` grouped by provider in that order, keeping their order within a provider. Pure. */
export function byProvider<T>(items: readonly T[], idOf: (item: T) => string): T[] {
  return items.map((item, i) => ({ item, i })).sort((a, b) => providerRank(idOf(a.item)) - providerRank(idOf(b.item)) || a.i - b.i).map((x) => x.item);
}
