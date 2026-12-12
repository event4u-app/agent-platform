import { useState, type ReactNode } from "react";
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
 * that Nexus's step-down removed. Refused by an owner record Nexus left behind
 * when it was uninstalled, the refusal screen offers to release that claim.
 */
export function ClaimGate({ engines, children }: { engines: ReactNode; children: ReactNode }) {
  // A released Nexus claim starts the start-up claim again, from the beginning.
  const [round, setRound] = useState(0);
  // A refused release: the claim is checked again, the refusal screen and its message stay.
  const [check, setCheck] = useState(0);
  return (
    <ClaimRound key={round} check={check} engines={engines} onReleased={() => setRound((n) => n + 1)} onRefused={() => setCheck((n) => n + 1)}>
      {children}
    </ClaimRound>
  );
}

function ClaimRound({
  engines,
  children,
  check,
  onReleased,
  onRefused,
}: {
  engines: ReactNode;
  children: ReactNode;
  check: number;
  onReleased: () => void;
  onRefused: () => void;
}) {
  const refused = useStartupEngines(check);
  if (refused === BESIDE_NEXUS) {
    return (
      <>
        {children}
        <BesideNexus />
      </>
    );
  }
  // Agent Nexus uninstalled while its owner record still names it: the refusal,
  // and, when nothing says Nexus runs, the release of its claim.
  if (refused) {
    return (
      <>
        <Refused message={refused} />
        <ServiceReturnOffer releaseOnly onReleased={onReleased} onRefused={onRefused} />
      </>
    );
  }
  return (
    <>
      {refused === null && engines}
      {children}
      {refused === null && <ServiceReturnOffer />}
    </>
  );
}
