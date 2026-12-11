import type { ReactNode } from "react";
import { BesideNexus, Refused } from "./refused.js";
import { ServiceReturnOffer } from "./service-return.js";
import { BESIDE_NEXUS, useStartupEngines } from "./startup.js";

/**
 * The background engines start only once the start-up claim went through. With
 * the other product installed for this user the window shows the refusal and
 * nothing else: no engine polls or writes the shared state folder. Beside an
 * Agent Nexus that takes this machine's commands the window opens, its commands
 * reach Nexus, Nexus' engines do the writing, and a bar points to Nexus. Once
 * the claim went through on its own, a bar may offer the background service
 * that Nexus's step-down removed.
 */
export function ClaimGate({ engines, children }: { engines: ReactNode; children: ReactNode }) {
  const refused = useStartupEngines();
  if (refused === BESIDE_NEXUS) {
    return (
      <>
        {children}
        <BesideNexus />
      </>
    );
  }
  if (refused) return <Refused message={refused} />;
  return (
    <>
      {refused === null && engines}
      {children}
      {refused === null && <ServiceReturnOffer />}
    </>
  );
}
