import type { fixture as en } from "../en/fixture.js";

/** German copy — `fixture` namespace (see en/fixture.ts). Informal "du"; every English key, no extras. */
export const fixture: { readonly [K in keyof typeof en]: string } = {
  "fixture.mostRoom": "am meisten Platz",
  "fixture.hasMostRoom": "{name} hat am meisten Platz",
  "fixture.terminalBody": "Terminal-Inhalt",
  "fixture.usageHistory": "Nutzungsverlauf",
  "fixture.pools": "Ansicht Projekte und Pools",
  "fixture.toolsCard": "agent-config-Karte",
  "fixture.section": "Bereich {name}",
};
