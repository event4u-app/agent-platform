import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { CliLacksCommand, type RemoteClipRow } from "../ipc.js";
import { ClipDevices, type DeviceDeps } from "./settings-clip-devices.js";

const rows: RemoteClipRow[] = [
  { id: 4, kind: "text", name: null, bytes: 12, starred: true, collections: ["Work"], preview: "hello from the laptop" },
  { id: 3, kind: "file", name: "shot.png", bytes: 2048, starred: false, collections: [] },
];

function deps(over: Partial<DeviceDeps> = {}): DeviceDeps {
  return {
    list: vi.fn(async () => ["me@laptop"]),
    set: vi.fn(async (action: "add" | "rm", host: string) => ({ ok: true as const, devices: action === "add" ? ["me@laptop", host] : [] })),
    show: vi.fn(async () => ({ ok: true as const, clips: rows })),
    sync: vi.fn(async () => ({ ok: true as const, opsIn: 3, clipsIn: 1, clipsOut: 2, refused: 0, missing: 0 })),
    drafts: vi.fn(async () => false),
    setDrafts: vi.fn(async () => {}),
    ...over,
  };
}

beforeEach(() => setLangForTests("en"));
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("Settings › Clips › Other machines", () => {
  it("lists the paired machines, pairs one, unpairs one", async () => {
    const d = deps();
    render(<ClipDevices deps={d} />);
    expect(await screen.findByText("me@laptop")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Host of a machine to pair"), { target: { value: "build-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(d.set).toHaveBeenCalledWith("add", "build-01");
    expect(await screen.findByText("build-01")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unpair me@laptop" }));
    expect(d.set).toHaveBeenLastCalledWith("rm", "me@laptop");
    expect(await screen.findByText("No paired machines.")).toBeTruthy();
  });

  it("a host that is not one is refused before the CLI is asked", async () => {
    const d = deps();
    render(<ClipDevices deps={d} />);
    await screen.findByText("me@laptop");
    fireEvent.change(screen.getByLabelText("Host of a machine to pair"), { target: { value: "-oProxyCommand=x" } });
    fireEvent.click(screen.getByRole("button", { name: "Pair" }));
    expect(d.set).not.toHaveBeenCalled();
    expect((await screen.findByRole("alert")).textContent).toContain("A host is a name from your ssh config");
  });

  it("Show asks the machine live and renders its rows", async () => {
    const d = deps();
    render(<ClipDevices deps={d} />);
    fireEvent.click(await screen.findByRole("button", { name: "Show the clips of me@laptop" }));
    expect(d.show).toHaveBeenCalledWith("me@laptop");
    expect(await screen.findByText("hello from the laptop")).toBeTruthy();
    expect(screen.getByText("shot.png")).toBeTruthy();
    expect(screen.getByText("Newest clips on me@laptop")).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
  });

  it("Sync collections reports what moved", async () => {
    const d = deps({ sync: vi.fn(async () => ({ ok: true as const, opsIn: 3, clipsIn: 1, clipsOut: 2, refused: 1, missing: 0 })) });
    render(<ClipDevices deps={d} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sync collections with me@laptop" }));
    expect(d.sync).toHaveBeenCalledWith("me@laptop");
    expect(await screen.findByText(/3 changes and 1 clips came in, 2 clips went out/)).toBeTruthy();
    expect(screen.getByText(/1 clip or change was refused/)).toBeTruthy();
  });

  it("pictures held back because text recognition did not check them are said, with the command that sends them", async () => {
    const synced = { ok: true as const, opsIn: 0, clipsIn: 0, clipsOut: 0, refused: 2, missing: 2, unchecked: 2 };
    render(<ClipDevices deps={deps({ sync: vi.fn(async () => synced) })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sync collections with me@laptop" }));
    expect(await screen.findByText(/2 pictures here were not checked for text and stayed here/)).toBeTruthy();
    expect(screen.getByText(/agent-nexus clip devices sync me@laptop --yes/)).toBeTruthy();
    cleanup();
    setLangForTests("de");
    render(<ClipDevices deps={deps({ sync: vi.fn(async () => ({ ...synced, unchecked: 1 })) })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sammlungen mit me@laptop abgleichen" }));
    expect(await screen.findByText(/1 Bild hier wurde nicht auf Text geprüft und bleibt hier/)).toBeTruthy();
  });

  it("a refusal is said in words, with what the CLI said beside it", async () => {
    const d = deps({ sync: vi.fn(async () => ({ ok: false as const, reason: "off", message: "me@laptop: receiving clips over SSH is off" })) });
    render(<ClipDevices deps={d} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sync collections with me@laptop" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Clips over SSH are off on one of the two machines");
    expect(alert.textContent).toContain("receiving clips over SSH is off");
  });

  it("an older CLI shows that it cannot do this yet", async () => {
    render(<ClipDevices deps={deps({ list: vi.fn(async () => Promise.reject(new CliLacksCommand("clip devices list"))) })} />);
    expect(await screen.findByText("This Agent Nexus CLI cannot reach other machines yet. Update it to use this.")).toBeTruthy();
  });

  describe("drafts into sessions here", () => {
    const LABEL = "Let paired machines put drafts into sessions here";

    it("shows the state the remote readout has, off by default, with what it means", async () => {
      render(<ClipDevices deps={deps()} />);
      const sw = await screen.findByRole("switch", { name: LABEL });
      await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
      expect(screen.getByText(/always goes into the Inbox collection first/)).toBeTruthy();
      expect(screen.getByText(/agent-nexus remote clip-drafts on/)).toBeTruthy();
    });

    it("shows on when the readout says on", async () => {
      render(<ClipDevices deps={deps({ drafts: vi.fn(async () => true) })} />);
      const sw = await screen.findByRole("switch", { name: LABEL });
      await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    });

    it("turning it on asks the CLI and shows the new state", async () => {
      const d = deps();
      render(<ClipDevices deps={d} />);
      const sw = await screen.findByRole("switch", { name: LABEL });
      await waitFor(() => expect(d.drafts).toHaveBeenCalled());
      fireEvent.click(sw);
      await waitFor(() => expect(d.setDrafts).toHaveBeenCalledWith(true));
      await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    });

    it("a refusal from the CLI is shown and the switch stays off", async () => {
      const d = deps({ setDrafts: vi.fn(async () => Promise.reject(new Error("refused inside an agent session"))) });
      render(<ClipDevices deps={d} />);
      const sw = await screen.findByRole("switch", { name: LABEL });
      await waitFor(() => expect(d.drafts).toHaveBeenCalled());
      fireEvent.click(sw);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toContain("refused inside an agent session");
      expect(sw.getAttribute("aria-checked")).toBe("false");
    });

    it("speaks German", async () => {
      setLangForTests("de");
      render(<ClipDevices deps={deps()} />);
      expect(await screen.findByRole("switch", { name: "Gekoppelte Rechner dürfen Entwürfe in Sitzungen hier setzen" })).toBeTruthy();
      expect(screen.getByText(/landet immer zuerst in der Sammlung Inbox/)).toBeTruthy();
    });
  });

  it("speaks German", async () => {
    setLangForTests("de");
    render(<ClipDevices deps={deps()} />);
    expect(await screen.findByText("Andere Rechner")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sammlungen mit me@laptop abgleichen" })).toBeTruthy();
  });
});
