/** Settings › Environments (road-to-environments-started-from-nexus 2.5): the warning notices switch and the product's
 *  global defaults, written through `agent-environment settings`. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import type { EnvironmentAnswer } from "../ipc.js";
import { setLangForTests, t } from "../i18n/index.js";
import { ASProvider } from "../vm/store.js";
import { emptyViewModel } from "../vm/load.js";
import { createNoticesStore } from "./adapter/environment-notices.js";
import { EnvironmentAutosweepRow, EnvironmentDefaults, EnvironmentNoticesRow, EnvironmentSessionRow, TaskFoldersRow, type EnvironmentSettingsIo } from "./environment-settings.js";
import { ENVIRONMENT_INSTALL_COMMAND } from "./environments.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

const inWindow = (el: ReactElement) => render(<ASProvider initial={emptyViewModel()} actions={() => ({}) as never}>{el}</ASProvider>);

const answer = (rows: { key: string; value: string; source: string }[]): EnvironmentAnswer => ({ ok: true, value: { contract: 1, settings: rows } });
const ROWS = [
  { key: "clock.lifetime", value: "8h", source: "built-in" },
  { key: "clock.retention", value: "7d", source: "built-in" },
  { key: "clock.share", value: "2h", source: "built-in" },
  { key: "clock.warning", value: "15m", source: "setting" },
];

function io(reads: EnvironmentAnswer[], fail?: { key: string; message: string }): EnvironmentSettingsIo & { sets: string[][] } {
  const sets: string[][] = [];
  let i = 0;
  return {
    sets,
    settings: vi.fn(async () => reads[Math.min(i++, reads.length - 1)]!),
    set: vi.fn(async (key: string, value: string) => {
      sets.push([key, value]);
      if (fail?.key === key) return { ok: false, reason: "failed", message: fail.message, code: 2 } as EnvironmentAnswer;
      return { ok: true, value: { contract: 1 } } as EnvironmentAnswer;
    }),
  };
}


describe("the product's defaults", () => {
  it("shows each default and says a changed one never touches a running environment", async () => {
    inWindow(<EnvironmentDefaults io={io([answer(ROWS)])} />);
    await waitFor(() => expect(screen.getByText(/never changes a running environment/)).toBeTruthy());
    expect((screen.getAllByRole("textbox") as HTMLInputElement[]).map((x) => x.value)).toEqual(["8h", "7d", "2h", "15m"]);
  });

  it("Save writes each changed key in order, reads again and says it saved", async () => {
    const fake = io([answer(ROWS), answer([{ ...ROWS[0]!, value: "4h", source: "setting" }, ROWS[1]!, ROWS[2]!, { ...ROWS[3]!, value: "30m" }])]);
    inWindow(<EnvironmentDefaults io={fake} />);
    await waitFor(() => expect(screen.getAllByRole("textbox")).toHaveLength(4));
    const [life, , , warn] = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.change(warn!, { target: { value: "30m" } });
    fireEvent.change(life!, { target: { value: "4h" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(fake.sets).toEqual([
      ["clock.lifetime", "4h"],
      ["clock.warning", "30m"],
    ]);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(t("environments.settings.saved")));
    expect(fake.settings).toHaveBeenCalledTimes(2);
    expect((screen.getAllByRole("textbox") as HTMLInputElement[]).map((x) => x.value)).toEqual(["4h", "7d", "2h", "30m"]);
  });

  it("a refused write stops there and shows the product's message", async () => {
    const fake = io([answer(ROWS)], { key: "clock.lifetime", message: "not a duration" });
    inWindow(<EnvironmentDefaults io={fake} />);
    await waitFor(() => expect(screen.getAllByRole("textbox")).toHaveLength(4));
    const [life, retention] = screen.getAllByRole("textbox") as HTMLInputElement[];
    fireEvent.change(life!, { target: { value: "4h" } });
    fireEvent.change(retention!, { target: { value: "3d" } });
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(fake.sets).toEqual([["clock.lifetime", "4h"]]);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("not a duration"));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("without Agent Environment: the install hint and nothing to save", async () => {
    inWindow(<EnvironmentDefaults io={io([{ ok: false, reason: "not-installed", message: "", code: 6 }])} />);
    await waitFor(() => expect(screen.getByText(ENVIRONMENT_INSTALL_COMMAND)).toBeTruthy());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a product that does not answer shows its message", async () => {
    inWindow(<EnvironmentDefaults io={io([{ ok: false, reason: "failed", message: "engine down", code: 4 }])} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("engine down"));
  });

  it("speaks German in a German window", async () => {
    setLangForTests("de");
    inWindow(<EnvironmentDefaults io={io([{ ok: false, reason: "not-installed", message: "", code: 6 }])} />);
    await waitFor(() => expect(screen.getByText(/nicht installiert/)).toBeTruthy());
  });
});

describe("the warning notices switch", () => {
  const sw = () => screen.getByRole("switch", { name: t("environments.settings.notices") }) as HTMLButtonElement;

  it("is disabled until the setting is read, then shows it and keeps the window's reading in step", async () => {
    let answer: (on: boolean) => void = () => {};
    const store = createNoticesStore(async () => true);
    const write = vi.fn(async () => {});
    inWindow(<EnvironmentNoticesRow read={() => new Promise<boolean>((r) => (answer = r))} write={write} store={store} />);
    expect(sw().disabled).toBe(true);
    await act(async () => answer(true));
    expect(sw().disabled).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect(store.get()).toBe("on");
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledWith(false);
    expect(store.get()).toBe("off");
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  it("a CLI that cannot answer leaves the switch disabled and the notices on", async () => {
    const store = createNoticesStore(() => Promise.reject(new Error("unknown command")));
    inWindow(<EnvironmentNoticesRow read={() => Promise.reject(new Error("unknown command"))} write={vi.fn()} store={store} />);
    await act(async () => {});
    expect(sw().disabled).toBe(true);
    store.load();
    await act(async () => {});
    expect(store.get()).toBe("on");
  });

  it("one write at a time: disabled while it runs, then showing what was written (review finding)", async () => {
    const store = createNoticesStore(async () => true);
    let finish: () => void = () => {};
    const write = vi.fn((_on: boolean) => new Promise<void>((r) => (finish = r)));
    inWindow(<EnvironmentNoticesRow read={async () => true} write={write} store={store} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().disabled).toBe(true);
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(sw().disabled).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect(store.get()).toBe("off");
  });

  it("a re-read that lands while a write runs does not undo what was written", async () => {
    const store = createNoticesStore(async () => true);
    let finish: () => void = () => {};
    const write = vi.fn((_on: boolean) => new Promise<void>((r) => (finish = r)));
    inWindow(<EnvironmentNoticesRow read={async () => true} write={write} store={store} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    // The window comes back to the front and reads the setting before the write landed.
    await act(async () => store.set(true));
    await act(async () => finish());
    expect(store.get()).toBe("off");
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  it("a refused write turns the switch back", async () => {
    const store = createNoticesStore(async () => true);
    inWindow(<EnvironmentNoticesRow read={async () => true} write={() => Promise.reject(new Error("no"))} store={store} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect(store.get()).toBe("on");
  });
});

describe("the session variables switch (roadmap 5.1)", () => {
  const sw = () => screen.getByRole("switch", { name: t("environments.settings.session") }) as HTMLButtonElement;

  it("is disabled until read, shows the setting (off by default) and writes a change", async () => {
    let answer: (on: boolean) => void = () => {};
    const write = vi.fn(async () => {});
    inWindow(<EnvironmentSessionRow read={() => new Promise<boolean>((r) => (answer = r))} write={write} />);
    expect(sw().disabled).toBe(true);
    await act(async () => answer(false));
    expect(sw().disabled).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledWith(true);
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("names the variables a session gets", async () => {
    inWindow(<EnvironmentSessionRow read={async () => false} write={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByText(/AGENT_NEXUS_ENVIRONMENT_URL/)).toBeTruthy();
  });

  it("a CLI that cannot answer leaves the switch disabled and off", async () => {
    inWindow(<EnvironmentSessionRow read={() => Promise.reject(new Error("unknown command"))} write={vi.fn()} />);
    await act(async () => {});
    expect(sw().disabled).toBe(true);
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  it("one write at a time, and a refused write turns the switch back", async () => {
    let fail: (e: Error) => void = () => {};
    const write = vi.fn((_on: boolean) => new Promise<void>((_r, j) => (fail = j)));
    inWindow(<EnvironmentSessionRow read={async () => false} write={write} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().disabled).toBe(true);
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error("no")));
    expect(sw().disabled).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  it("a row opened again while a write runs reads after the write, not before it (review finding)", async () => {
    let finish: () => void = () => {};
    let stored = true;
    const write = vi.fn((on: boolean) => new Promise<void>((r) => (finish = () => ((stored = on), r()))));
    const read = vi.fn(async () => stored);
    const first = inWindow(<EnvironmentSessionRow read={read} write={write} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    first.unmount();
    inWindow(<EnvironmentSessionRow read={read} write={write} />);
    await act(async () => {});
    expect(sw().disabled).toBe(true);
    await act(async () => finish());
    await waitFor(() => expect(sw().disabled).toBe(false));
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });
});

describe("the sweep from the service switch", () => {
  const sw = () => screen.getByRole("switch", { name: t("environments.settings.autosweep") }) as HTMLButtonElement;

  it("is disabled until read, shows what was read, and writes the other value", async () => {
    let answer: (on: boolean | null) => void = () => {};
    const write = vi.fn(async (_on: boolean) => {});
    inWindow(<EnvironmentAutosweepRow read={() => new Promise<boolean | null>((r) => (answer = r))} write={write} />);
    expect(sw().disabled).toBe(true);
    await act(async () => answer(false));
    expect(sw().disabled).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledWith(true);
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("a CLI without the command, or one that cannot answer, leaves it disabled", async () => {
    inWindow(<EnvironmentAutosweepRow read={async () => null} write={vi.fn()} />);
    await act(async () => {});
    expect(sw().disabled).toBe(true);
  });

  it("one write at a time, and a refused write turns the switch back", async () => {
    let finish: () => void = () => {};
    const write = vi.fn((_on: boolean) => new Promise<void>((r) => (finish = r)));
    inWindow(<EnvironmentAutosweepRow read={async () => false} write={write} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().disabled).toBe(true);
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(sw().getAttribute("aria-checked")).toBe("true");
  });

  it("a refused write shows what it was", async () => {
    inWindow(<EnvironmentAutosweepRow read={async () => false} write={() => Promise.reject(new Error("no"))} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });
});

describe("the task folders switch", () => {
  const sw = () => screen.getByRole("switch", { name: t("environments.settings.taskFolders") }) as HTMLButtonElement;

  it("is disabled until read, shows what was read, and writes the other value", async () => {
    let answer: (on: boolean | null) => void = () => {};
    const write = vi.fn(async (_on: boolean) => {});
    inWindow(<TaskFoldersRow read={() => new Promise<boolean | null>((r) => (answer = r))} write={write} />);
    expect(sw().disabled).toBe(true);
    await act(async () => answer(true));
    expect(sw().disabled).toBe(false);
    expect(sw().getAttribute("aria-checked")).toBe("true");
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledWith(false);
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });

  it("an older CLI leaves it disabled", async () => {
    inWindow(<TaskFoldersRow read={async () => null} write={vi.fn()} />);
    await act(async () => {});
    expect(sw().disabled).toBe(true);
  });

  it("one write at a time, and a refused write turns the switch back", async () => {
    let finish: () => void = () => {};
    const write = vi.fn((_on: boolean) => new Promise<void>((r) => (finish = r)));
    inWindow(<TaskFoldersRow read={async () => false} write={write} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().disabled).toBe(true);
    await act(async () => void fireEvent.click(sw()));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(sw().getAttribute("aria-checked")).toBe("true");
    cleanup();
    inWindow(<TaskFoldersRow read={async () => false} write={() => Promise.reject(new Error("no"))} />);
    await act(async () => {});
    await act(async () => void fireEvent.click(sw()));
    expect(sw().getAttribute("aria-checked")).toBe("false");
  });
});
