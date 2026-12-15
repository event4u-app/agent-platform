// road-to-environments-wherever-they-run 4.1 (AC-5): cloud is tier 4, off until the person turns
// it on (road-to-an-environment-on-a-managed-cloud). Until that setting exists, no window offers a
// cloud machine: not as a tier, not in the start dialog, not in a text either window can show.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MACHINE_TIERS, parseMachines, type MachineRecord } from "../contract.js";
import { tierText } from "../format.js";
import { de } from "../i18n/de/index.js";
import { en } from "../i18n/en/index.js";
import { LANGUAGES, setEnvironmentUiLanguage } from "../i18n/index.js";
import { NOW } from "../test/fixture.js";
import { MachinesPage } from "./MachinesPage.js";
import { StartDialog } from "./StartDialog.js";

const CLOUD = /cloud|wolke/i;

afterEach(() => {
  cleanup();
  act(() => setEnvironmentUiLanguage("en"));
});

const machine = (over: Partial<MachineRecord> = {}): MachineRecord => ({ name: "box", tier: "rented", ssh: "box-host", installed: { version: "0.1.0", home: "/h" }, simulated: null, ...over });
const handlers = { onAdd: () => {}, onInstall: () => {}, onUninstall: () => {}, onRemove: () => {}, onSetDefault: () => {} };

describe("no window offers a cloud machine while cloud is off (4.1)", () => {
  it("the tiers a window can pick are the three owned ones", () => {
    expect([...MACHINE_TIERS].sort()).toEqual(["own-remote", "own-site", "rented"]);
  });

  it("a record claiming a cloud tier reads as rented, and is shown as rented", () => {
    const [m] = parseMachines(JSON.stringify({ contract: 1, machines: [{ name: "c1", ssh: "c1", tier: "cloud", installed: null }] }));
    expect(m?.tier).toBe("rented");
    expect(tierText("cloud")).toBe(tierText("rented"));
  });

  it("no translation in any language names a cloud", () => {
    for (const table of [en, de] as Record<string, string>[]) {
      const hits = Object.entries(table).filter(([k, v]) => CLOUD.test(k) || CLOUD.test(v));
      expect(hits).toEqual([]);
    }
  });

  for (const lang of LANGUAGES) {
    it(`the machines page offers no cloud tier and no cloud text (${lang})`, () => {
      act(() => setEnvironmentUiLanguage(lang));
      const { container } = render(<MachinesPage machines={[machine({ name: "big" })]} defaultMachine="local" person {...handlers} />);
      const form = screen.getByRole("form");
      const tierSelect = Array.from(form.querySelectorAll("select")).find((s) => Array.from(s.options).some((o) => o.value === "rented"));
      expect(Array.from(tierSelect?.options ?? []).map((o) => o.value).sort()).toEqual(["own-remote", "own-site", "rented"]);
      expect(container.textContent ?? "").not.toMatch(CLOUD);
      for (const input of Array.from(form.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]"))) fireEvent.click(input);
      expect(container.textContent ?? "").not.toMatch(CLOUD);
    });

    it(`the start dialog offers no cloud machine (${lang})`, () => {
      act(() => setEnvironmentUiLanguage(lang));
      const { container } = render(
        <StartDialog
          target="main · /w/shop.yml"
          defaultLifetime={{ value: "8h", source: "built-in" }}
          person
          now={NOW}
          onCancel={() => {}}
          onStart={() => {}}
          machines={[{ name: "box", tier: "rented", ready: true }, { name: "c1", tier: "cloud", ready: true }]}
          machine="box"
        />,
      );
      expect(container.textContent ?? "").not.toMatch(CLOUD);
    });
  }
});
