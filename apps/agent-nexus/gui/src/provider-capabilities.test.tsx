// road-to-parts-that-say-what-they-can-do 5.2: views read what a provider can do
// from its record in `providers status --json`, not from its name.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NO_PROVIDER_CAPABILITIES, PROVIDER_CAPABILITIES, capabilitiesOf, capsFromStatus } from "./provider-capabilities.js";
import { providerName } from "./provider-identity.js";
import { providersFromStatus } from "./vm/build.js";
import type { ProvidersStatus, SessionRow } from "./transforms.js";
import { menuFor } from "./v3/adapter/data.js";
import { V3Window } from "./v3/window.js";
import { data, slots } from "./v3/window-fixture.js";
import { installMemoryStorage } from "./redesign/engines/test-storage.js";

installMemoryStorage();
afterEach(cleanup);

const surfaces = { cli: true, ui: true, installed: true, binaryPath: null };
const status = (claude: Record<string, unknown> | undefined): ProvidersStatus =>
  ({ claude: { ...surfaces, ...(claude ? { capabilities: claude } : {}) }, codex: { ...surfaces }, antigravity: { ...surfaces, capabilities: { ...PROVIDER_CAPABILITIES.antigravity } } }) as ProvidersStatus;
const row = (over: Partial<SessionRow> = {}): SessionRow => ({ provider: "claude", profile: "work", sessionId: "s1", projectDir: "-r", cwd: "/r", mtimeMs: 0, live: true, ...over });

describe("the capability record in the readout", () => {
  it("is taken as the CLI states it: a stated false stays false, an unknown key is dropped (snapshot)", () => {
    const [claude] = providersFromStatus(status({ ...PROVIDER_CAPABILITIES.claude, move: false, teleport: true }));
    expect(claude!.capabilities).toEqual({ ...PROVIDER_CAPABILITIES.claude, move: false });
    expect(claude!.capabilities).not.toHaveProperty("teleport");
  });

  it("from a CLI before the record: the built-in provider's own record, nothing else changes", () => {
    const ps = providersFromStatus(status(undefined));
    expect(ps.map((p) => p.capabilities)).toEqual([PROVIDER_CAPABILITIES.claude, PROVIDER_CAPABILITIES.codex, PROVIDER_CAPABILITIES.antigravity]);
  });

  it("a provider the app has no record for can do nothing until it says so", () => {
    expect(capsFromStatus("acme", undefined)).toEqual(NO_PROVIDER_CAPABILITIES);
    expect(capabilitiesOf([])("acme")).toEqual(NO_PROVIDER_CAPABILITIES);
    expect(capabilitiesOf([])("codex")).toEqual(PROVIDER_CAPABILITIES.codex);
  });
});

describe("a provider lacking a capability: the control is absent, not failing", () => {
  const caps = (move: boolean) => capabilitiesOf(providersFromStatus(status({ ...PROVIDER_CAPABILITIES.claude, move })));

  it("the session menu reads `move` from the record, for Claude as for any provider", () => {
    expect(menuFor(row(), false, "persistent", caps(true))).toContain("Hand off…");
    const without = menuFor(row(), false, "persistent", caps(false));
    expect(without).not.toContain("Hand off…");
    expect(without).not.toContain("Move to another account…");
    expect(without).toContain("Rename…");
  });

  it("in the window: ⋯ on a session whose provider cannot move lists no Hand off or Move", () => {
    for (const move of [true, false]) {
      render(<V3Window data={{ ...data(), menu: () => menuFor(row(), false, "persistent", caps(move)) }} slots={slots} act={vi.fn()} />);
      fireEvent.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
      fireEvent.click(screen.getByLabelText("Session actions"));
      const menu = screen.getByRole("menu");
      expect(within(menu).queryByText("Hand off…") !== null).toBe(move);
      expect(within(menu).queryByText("Move to another account…") !== null).toBe(move);
      expect(within(menu).getByText("Rename…")).toBeTruthy();
      cleanup();
    }
  });
});

describe("identity goes through one helper", () => {
  it("names a provider by its label, and an unknown one by its own id — never as Claude", () => {
    expect(["claude", "codex", "antigravity", "acme"].map(providerName)).toEqual(["Claude", "Codex", "Antigravity", "acme"]);
  });
});
