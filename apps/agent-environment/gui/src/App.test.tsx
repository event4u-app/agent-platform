import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentRecord } from "@event4u/environment-ui";
import { allowedShape } from "./cli-allowlist.js";

// A stand-in for the Rust command: it answers like agent-environment would,
// records every argument list, and refuses one the allowlist would refuse.
const calls: { window: string; args: string[] }[] = [];
let envs: EnvironmentRecord[] = [];
let window = "main";
let settings: Record<string, string> = {};
/** What `whoami` answers: the CLI's caller rule, decided outside the window. */
let caller: "person" | "agent" = "agent";
let statusError: string | null = null;

function record(over: Partial<EnvironmentRecord>): EnvironmentRecord {
  return {
    schema: 1,
    id: "shop.main",
    project: "shop",
    tree: "main",
    slot: 0,
    port: 47100,
    composeProject: "ae-shop-0",
    manifest: "/work/shop-environment/agent-environment.yml",
    url: "http://127.0.0.1:47100/",
    state: "ready",
    reason: null,
    trees: { shop: { dir: "/work/shop", source: "main" } },
    clocks: {
      lifetime: { value: "8h", source: "built-in", deadline: "2026-12-12T12:00:00Z" },
      retention: { value: "7d", source: "built-in", deadline: null },
      share: { value: "2h", source: "built-in", deadline: null },
    },
    databases: [],
    secretKeys: [],
    links: [],
    switches: {},
    bind: { address: "127.0.0.1", shared: false },
    op: null,
    created: "2026-12-12T04:00:00Z",
    updated: "2026-12-12T04:00:00Z",
    ...over,
  };
}

const out = (data: unknown, code = 0) => ({ code, stdout: `${JSON.stringify({ contract: 1, ...(data as object) })}\n`, stderr: "" });

function fakeCli(args: string[]) {
  calls.push({ window, args });
  if (allowedShape(window, args) === null) throw new Error(`refused: agent-environment ${args[0]}`);
  const [cmd, a1, a2, a3] = args;
  switch (cmd) {
    case "status":
      return statusError ? out({ error: { exit: 5, message: statusError } }, 5) : out({ environments: envs });
    case "whoami":
      return out({ caller, reason: caller === "person" ? "no agent marker and no agent program among its parents" : "an agent program (claude) is among this process's parents" });
    case "plan":
      return out({ plan: { clocks: { lifetime: { value: "4h", source: "manifest", deadline: null } } } });
    case "up": {
      const tree = args[args.indexOf("--tree") + 1]!;
      envs = [...envs, record({ id: `shop.${tree}`, tree, slot: envs.length, port: 47100 + envs.length, state: "starting" })];
      return { code: 0, stdout: `${JSON.stringify({ event: "accepted", op: "op-1", env: `shop.${tree}`, kind: "up", joined: false })}\n`, stderr: "" };
    }
    case "start":
    case "stop":
      envs = envs.map((e) => (e.id === a1 ? { ...e, state: cmd === "stop" ? "stopped" : "starting" } : e));
      return out({ id: a1, state: cmd === "stop" ? "stopped" : "starting" });
    case "lifetime":
      envs = envs.map((e) => (e.id === a1 ? { ...e, clocks: { ...e.clocks, lifetime: { ...e.clocks.lifetime, deadline: "2026-12-12T20:00:00Z" } } } : e));
      return out({ id: a1 });
    case "settings":
      if (a1 === "set") settings[a2!] = a3!;
      // The CLI's shape: a row per key, with its source (contract § Settings).
      return out({ settings: ["clock.lifetime", "clock.retention", "clock.share", "clock.warning"].map((key) => ({ key, value: settings[key] ?? { "clock.lifetime": "8h", "clock.retention": "7d", "clock.share": "2h", "clock.warning": "15m" }[key], source: key in settings ? "setting" : "built-in", describe: "" })) });
    default:
      return out({ error: { exit: 2, message: `unknown command ${cmd}` } }, 2);
  }
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, payload?: { args?: string[] }) => {
    if (cmd === "environment_cli") return fakeCli(payload!.args!);
    return null;
  }),
}));

const { App } = await import("./App.js");
const { TrayApp } = await import("./TrayApp.js");
const NOW = () => new Date("2026-12-12T10:00:00Z");

beforeEach(() => {
  calls.length = 0;
  window = "main";
  settings = {};
  caller = "agent";
  statusError = null;
  envs = [record({}), record({ id: "shop.feature-x", tree: "feature-x", slot: 1, port: 47101, url: "http://127.0.0.1:47101/", state: "stopped" })];
});
afterEach(cleanup);

describe("the window", () => {
  it("lists the environments the CLI reports, read with status --json", async () => {
    render(<App now={NOW} />);
    await waitFor(() => expect(screen.getAllByTestId("env-row")).toHaveLength(2));
    expect(calls.find((c) => c.args[0] === "status")).toEqual({ window: "main", args: ["status", "--json"] });
    expect(screen.getByRole("button", { name: "shop.main" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "shop.feature-x" })).toBeTruthy();
    expect(screen.getByText("http://127.0.0.1:47100/")).toBeTruthy();
  });

  it("stops, extends and starts through the CLI with the environment's id, and reads again after", async () => {
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    fireEvent.click(within(card).getByRole("button", { name: "Extend" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["lifetime", "shop.main", "--extend", "1h", "--json"]));
    await waitFor(() => expect(screen.getByTestId("env-clock").textContent).toBe("Stops in 10 h 0 min"));
    fireEvent.click(within(screen.getByRole("region", { name: "Environment shop.main" })).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["stop", "shop.main", "--json"]));
    const stopped = await screen.findByRole("button", { name: "Start" });
    fireEvent.click(stopped);
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["start", "shop.main", "--detach", "--json"]));
    expect(calls.at(-1)?.args).toEqual(["status", "--json"]);
  });

  it("starts a new environment with the lifetime the person picked, preset from the CLI's plan", async () => {
    render(<App now={NOW} />);
    await screen.findAllByTestId("env-row");
    fireEvent.click(screen.getByRole("button", { name: "Start new" }));
    fireEvent.change(screen.getByRole("textbox", { name: /^Manifest/ }), { target: { value: "/work/shop-environment/agent-environment.yml" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Tree" }), { target: { value: "feature-y" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const dialog = await screen.findByRole("dialog");
    expect(calls.map((c) => c.args)).toContainEqual(["plan", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-y", "--json"]);
    expect(within(dialog).getByTestId("env-start-default").textContent).toBe("Default (project): 4h");
    expect(within(dialog).queryByRole("radio", { name: "Until I stop it" })).toBeNull();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Duration" }), { target: { value: "2h" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getAllByTestId("env-row")).toHaveLength(3));
    expect(calls.map((c) => c.args)).toContainEqual(["up", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-y", "--for", "2h", "--detach", "--json"]);
    expect(screen.getByRole("button", { name: "shop.feature-y" })).toBeTruthy();
  });

  it("offers a lifetime of never only when whoami answers person, and starts with --for never", async () => {
    caller = "person";
    render(<App now={NOW} />);
    await screen.findAllByTestId("env-row");
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["whoami", "--json"]));
    fireEvent.click(screen.getByRole("button", { name: "Start new" }));
    fireEvent.change(screen.getByRole("textbox", { name: /^Manifest/ }), { target: { value: "/work/shop-environment/agent-environment.yml" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Tree" }), { target: { value: "feature-z" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("radio", { name: "Until I stop it" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["up", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-z", "--for", "never", "--detach", "--json"]));
  });

  it("writes a changed default through settings set", async () => {
    render(<App now={NOW} />);
    await screen.findAllByTestId("env-row");
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const lifetime = await screen.findByRole("textbox", { name: /^Lifetime/ });
    fireEvent.change(lifetime, { target: { value: "4h" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/Running environments keep the values/);
    expect(calls.map((c) => c.args)).toContainEqual(["settings", "set", "clock.lifetime", "4h", "--json"]);
    expect(settings).toEqual({ "clock.lifetime": "4h" });
  });

  it("shows the CLI's error instead of a list it did not get", async () => {
    envs = [];
    statusError = "the container engine does not answer";
    render(<App now={NOW} />);
    expect((await screen.findByRole("alert")).textContent).toBe("agent-environment answered with an error: the container engine does not answer");
  });
});

describe("the tray", () => {
  it("shows the running environments and stops one from the tray window", async () => {
    window = "tray";
    render(<TrayApp now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    expect(screen.queryByRole("region", { name: "Environment shop.feature-x" })).toBeNull();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Stop" })));
    await waitFor(() => expect(calls).toContainEqual({ window: "tray", args: ["stop", "shop.main", "--json"] }));
    await screen.findByText("No environment is running.");
  });
});
