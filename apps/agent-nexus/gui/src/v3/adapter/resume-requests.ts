/**
 * Carrying on after a limit, the app's half (CLI after-limit.ts): when an account
 * is free again, the service leaves a request for each stopped session it could
 * not type into. The window takes them and sends the message into the chat it
 * holds for that session — unless that chat already runs a turn again.
 */
import { useEffect, useRef } from "react";
import { takeResumeRequests, type ResumeRequestRow } from "../../ipc.js";
import type { Chat } from "./chats.js";
import { pollTopic } from "./engine-notices.js";

export const RESUME_POLL_MS = 5000;

/** Sends one request into its chat. Pure but for `chat.send`. */
export function deliverResume(r: ResumeRequestRow, chatOf: (key: string) => Chat | null): "sent" | "running" | "no-chat" {
  const chat = chatOf(r.key);
  if (!chat || chat.status !== "ready") return "no-chat";
  if (chat.turnOpen) return "running";
  chat.send(r.text, []);
  return "sent";
}

export function useResumeRequests(chatOf: (key: string) => Chat | null, pollMs: number = RESUME_POLL_MS): void {
  const ref = useRef(chatOf);
  ref.current = chatOf;
  useEffect(() => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        for (const r of await takeResumeRequests()) deliverResume(r, ref.current);
      } catch {
        /* no CLI yet, or one without the command: try again next tick */
      } finally {
        busy = false;
      }
    };
    void tick();
    // The daemon queues a request when a limit resets, which the engine tells as `limits`;
    // `needs` for a stopped session. With the watch held the timer runs once a minute.
    return pollTopic({ topics: ["needs", "limits"], fastMs: pollMs, tick });
  }, [pollMs]);
}
