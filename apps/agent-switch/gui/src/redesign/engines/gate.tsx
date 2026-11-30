import type { ReactNode } from "react";
import { BesideNexus, Refused } from "./refused.js";
import { BESIDE_NEXUS, useStartupEngines } from "./startup.js";

/**
 * The background engines start only once the start-up claim went through. With
 * the other product installed for this user the window shows the refusal and
 * nothing else: no engine polls or writes the shared state folder. Beside an
 * Agent Nexus that takes this machine's commands it shows the way to Nexus.
 */
export function ClaimGate({ engines, children }: { engines: ReactNode; children: ReactNode }) {
  const refused = useStartupEngines();
  if (refused === BESIDE_NEXUS) return <BesideNexus />;
  if (refused) return <Refused message={refused} />;
  return (
    <>
      {refused === null && engines}
      {children}
    </>
  );
}
