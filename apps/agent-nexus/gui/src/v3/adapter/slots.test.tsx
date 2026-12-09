import { describe, expect, it } from "vitest";
import { isValidElement, type ReactElement } from "react";
import { settingsSection } from "./slots.js";
import { SETTINGS_NAV } from "../settings.js";

describe("2.11 settings screens inside the v3 settings page", () => {
  // The 2.11 screens return their groups as a fragment and leave the spacing to
  // their parent column (flex-col gap-5). Dropped in raw, the section captions
  // ("USAGE LIMITS", "PRIVACY") sat flush between two cards.
  it.each(SETTINGS_NAV.filter((s) => !["Appearance", "Open in", "Agents", "Remote"].includes(s)))("%s keeps the 2.11 column spacing", (section) => {
    const el = settingsSection(section);
    expect(isValidElement(el)).toBe(true);
    expect(String((el as ReactElement<{ className?: string }>).props.className)).toMatch(/\bflex-col\b.*\bgap-5\b/);
  });

  it("Distribution gets the v3 window's way to Accounts › pools (the 2.11 store's screen is not read in v3)", () => {
    const accountsPools = () => {};
    const el = settingsSection("Distribution", { accountsPools }) as ReactElement<{ children: ReactElement<{ onProjectsAndPools?: () => void }> }>;
    expect(el.props.children.props.onProjectsAndPools).toBe(accountsPools);
  });

  it("General leaves out the 2.11 Light/Dark/System row: v3's own Appearance page themes the window", () => {
    const el = settingsSection("General") as ReactElement<{ children: ReactElement<{ appearance?: boolean }> }>;
    expect(el.props.children.props.appearance).toBe(false);
  });

  it("Voice is a settings section of its own, after Clips (3.7, 3.10, OQ-V6)", () => {
    expect(SETTINGS_NAV.indexOf("Voice")).toBe(SETTINGS_NAV.indexOf("Clips") + 1);
    const el = settingsSection("Voice") as ReactElement<{ children: ReactElement }>;
    expect((el.props.children.type as { name?: string }).name).toBe("VoiceSettingsPage");
  });

  it("v3's own sections stay out of it", () => {
    expect(settingsSection("Appearance")).toBeNull();
  });
});
