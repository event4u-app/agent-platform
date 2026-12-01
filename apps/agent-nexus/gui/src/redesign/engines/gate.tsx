import type { ReactNode } from "react";
import { Refused } from "./refused.js";
import { SwitchBeside } from "./beside-switch.js";
import { useStartupEngines } from "./startup.js";

/**
 * The background engines start only once the start-up claim went through. With
 * the other product installed for this user the window shows the refusal and
 * nothing else: no engine polls or writes the shared state folder. With Agent
 * Switch installed too, which passes its commands on here, a bar says one of the
 * two is enough.
 */
export function ClaimGate({ engines, children }: { engines: ReactNode; children: ReactNode }) {
  const refused = useStartupEngines();
  if (refused) return <Refused message={refused} />;
  return (
    <>
      {refused === null && engines}
      {children}
      {refused === null && <SwitchBeside />}
    </>
  );
}
