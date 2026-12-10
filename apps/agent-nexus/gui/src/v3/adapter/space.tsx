/**
 * The Space page and File in Space wired to the CLI (road-to-a-memory-that-travels-with-its-owner 3.1–3.3): the
 * calls are ipc.ts's `space*`, the setting is Settings › General's "Give Space entries to a session". Nothing
 * here keeps an entry: the page reads when it opens or refreshes, and its memory goes with it.
 */

import { useEffect, useState } from "react";

import * as ipc from "../../ipc.js";
import type { SessionRow } from "../../transforms.js";
import { SPACE_GIVE_SESSION_EVENT, getSpaceGiveSession } from "../../settings-store.js";
import { firstLine, type SpaceCaptureKind, type SpaceTaint } from "../../space-bridge.js";
import { SpacePage, type SpaceApi, type SpaceSessionTarget } from "../space.js";

/** The window's Space calls. */
export const SPACE_API: SpaceApi = { status: ipc.spaceStatus, list: ipc.spaceList, show: ipc.spaceShow, add: ipc.spaceAdd, act: ipc.spaceAct, hand: ipc.spaceHand };

/** Settings › General › Give Space entries to a session, followed while a page is open. */
export function useSpaceGiveSession(): boolean {
  const [on, setOn] = useState(getSpaceGiveSession);
  useEffect(() => {
    const read = () => setOn(getSpaceGiveSession());
    window.addEventListener(SPACE_GIVE_SESSION_EVENT, read);
    return () => window.removeEventListener(SPACE_GIVE_SESSION_EVENT, read);
  }, []);
  return on;
}

/** What File in Space prefills from a chat message: a note titled by its first line, the text marked as from a session (D11). Pure. */
export function fileFromMessage(text: string): { kind: SpaceCaptureKind; title: string; body: string; taint: SpaceTaint } {
  return { kind: "note", title: firstLine(text), body: text, taint: "session" };
}

export function SpaceSlot({ sessions, give, repos, api = SPACE_API }: { sessions: readonly SpaceSessionTarget[]; give: (key: string, text: string) => void; repos: readonly string[]; api?: SpaceApi }) {
  const giveOn = useSpaceGiveSession();
  return <SpacePage api={api} giveToSession={giveOn} sessions={sessions} give={give} repos={repos} />;
}

/** The repositories a Space entry can be handed to: the stored projects' repositories and the sessions' checkouts,
 *  each once, sorted. Pure. */
export function spaceRepos(projects: readonly ipc.ProjectJson[] | null | undefined, rows: readonly Pick<SessionRow, "git">[]): string[] {
  const all = [...(projects ?? []).filter((p) => !p.archived).flatMap((p) => p.members.filter((m) => m.kind === "repo").map((m) => m.path)), ...rows.flatMap((r) => (r.git?.toplevel ? [r.git.toplevel] : []))];
  return [...new Set(all)].sort((a, b) => a.localeCompare(b));
}
