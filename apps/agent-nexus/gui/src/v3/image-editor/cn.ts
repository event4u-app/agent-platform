import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class names joined, with conflicting Tailwind classes resolved (the same merge as Nexus's `lib/utils`). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
