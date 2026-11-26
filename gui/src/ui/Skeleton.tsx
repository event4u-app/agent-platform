import { cn } from "../lib/utils.js";

/** A quiet placeholder shaped like the content that is still being read. Decorative: the region around it says what loads. */
export function Skeleton({ className, width }: { className?: string; /** CSS width, e.g. "60%". */ width?: string }) {
  return <span aria-hidden="true" className={cn("block animate-pulse rounded bg-ac-raise motion-reduce:animate-none", className)} style={width ? { width } : undefined} />;
}
