import appIcon from "../../src-tauri/icons/source/app-icon.png";
import { cn } from "../lib/utils.js";

/** The app mark carries its own dark plate, so one image serves both themes. Bundle `i0`. */
export function AppLogo({ className }: { className?: string }) {
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <img src={appIcon} alt="" className="size-full" draggable={false} />
    </span>
  );
}
