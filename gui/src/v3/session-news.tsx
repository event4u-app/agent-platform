/** One session's news: a button beside the terminal's copy button opens the Needs-you sheet with only
 *  what is about that session (owner, 2026-11-29), instead of another strip in the window. */
import { createContext, useContext } from "react";
import { Bell } from "lucide-react";

/** Set by the window: opens the Needs-you sheet filtered to a session. */
export const SessionNews = createContext<((key: string) => void) | null>(null);

export function SessionNewsButton({ sessionKey }: { sessionKey: string }) {
  const open = useContext(SessionNews);
  if (!open) return null;
  const label = "Needs you and history of this session";
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={() => open(sessionKey)}
      className="inline-flex size-7 items-center justify-center rounded-md border border-ac-line bg-ac-panel text-ac-muted opacity-0 transition-opacity hover:text-ac-text focus-visible:opacity-100 group-hover/term:opacity-100 [&_svg]:size-3.5"
    >
      <Bell />
    </button>
  );
}
