import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLangForTests } from "../../../i18n/index.js";
import { AcRoot } from "../../../ui/AcRoot.js";
import { emptyViewModel } from "../../../vm/load.js";
import { ASProvider } from "../../../vm/store.js";

import { ActiveCliRepairRow } from "./general.js";

function mount(read: () => Promise<boolean>, write: (on: boolean) => Promise<void>) {
  return render(
    <AcRoot>
      <ASProvider initial={emptyViewModel()} actions={() => ({})}>
        <ActiveCliRepairRow read={read} write={write} />
      </ASProvider>
    </AcRoot>,
  );
}

describe("ActiveCliRepairRow (active-cli-repair)", () => {
  beforeEach(() => setLangForTests("en"));
  afterEach(cleanup);

  it("shows the CLI's value, default off, and turns it on there", async () => {
    const write = vi.fn(async () => {});
    mount(async () => false, write);
    const sw = await screen.findByRole("switch", { name: "Point terminals at Agent Nexus" });
    await waitFor(() => expect(sw.hasAttribute("disabled")).toBe(false));
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    await waitFor(() => expect(write).toHaveBeenCalledWith(true));
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("stays disabled when the CLI cannot be read", async () => {
    mount(async () => { throw new Error("unknown command"); }, vi.fn(async () => {}));
    const sw = await screen.findByRole("switch", { name: "Point terminals at Agent Nexus" });
    await new Promise((r) => setTimeout(r, 0));
    expect(sw.hasAttribute("disabled")).toBe(true);
  });

  it("speaks German", async () => {
    setLangForTests("de");
    mount(async () => true, vi.fn(async () => {}));
    const sw = await screen.findByRole("switch", { name: "Terminals auf Agent Nexus umstellen" });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
  });
});
