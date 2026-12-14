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
/** What `machine list --json` answers. */
let machines: Record<string, unknown>[] = [];
/** The exit code a named action ends with. */
let actionExit = 0;
/** The contract the CLI answers with: 2 today, 1 from an older install. */
let contract = 2;
/** What `doctor --collisions --json` answers: its JSON and exit code (1 when it has a finding), or a broken answer. */
let doctor: { data: Record<string, unknown>; code: number } | "garbage" = { data: { ok: true, manifest: "/work/shop-environment/agent-environment.yml", collisions: "on", findings: [], engine: null }, code: 0 };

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

const out = (data: unknown, code = 0) => ({ code, stdout: `${JSON.stringify({ contract, ...(data as object) })}\n`, stderr: "" });

function fakeCli(args: string[]) {
  calls.push({ window, args });
  if (allowedShape(window, args) === null) throw new Error(`refused: agent-environment ${args[0]}`);
  const [cmd, a1, a2, a3] = args;
  switch (cmd) {
    case "status":
      return statusError ? out({ error: { exit: 5, message: statusError } }, 5) : out({ environments: envs, warnings: [], machines: [{ machine: "local", tier: "local", answered: true, reason: null }] });
    case "machine":
      if (a1 === "list") return out({ machines });
      if (a1 === "add") machines = [...machines, { name: a2, ssh: args[args.indexOf("--ssh") + 1] ?? "big-host", tier: args[args.indexOf("--tier") + 1], installed: null }];
      if (a1 === "install") machines = machines.map((m) => (m.name === a2 ? { ...m, installed: { version: "0.1.0", home: "/h" } } : m));
      if (a1 === "uninstall") machines = machines.map((m) => (m.name === a2 ? { ...m, installed: null } : m));
      if (a1 === "remove") machines = machines.filter((m) => m.name !== a2);
      return out({ machine: a2 });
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
    case "actions":
      return out({ env: a1, state: "ready", url: "http://127.0.0.1:47100/", shareUrl: null, actions: [
        { name: "test", service: "api", command: ["vendor/bin/phpunit"], mode: "exec", description: "The test suite", builtIn: false, interactive: false },
        { name: "logs", service: null, command: [], mode: "exec", description: null, builtIn: true, interactive: false },
        { name: "shell", service: "web", command: ["sh"], mode: "exec", description: null, builtIn: true, interactive: true },
      ] });
    case "run":
      // The action's own exit code is the process's; its JSON still answers.
      return out({ env: a1, action: a2, service: "api", command: ["vendor/bin/phpunit"], mode: "exec", exit: actionExit, output: { foreign: true, source: `environment:${a1}/api`, text: "FAILURES! Tests: 12, Failures: 1\n", truncated: false } }, actionExit);
    case "doctor":
      if (doctor === "garbage") return { code: 2, stdout: "not json", stderr: "doctor failed" };
      return out(doctor.data, doctor.code);
    case "repair":
      envs = envs.map((e) => (e.id === a1 ? { ...e, links: e.links.map((l) => ({ ...l, ok: true })) } : e));
      return out({ id: a1, service: a2, recreated: [a2], state: "ready", reason: null, links: [] });
    case "settings":
      if (a1 === "set") settings[a2!] = a3!;
      // The CLI's shape: a row per key, with its source (contract § Settings).
      return out({ settings: ["clock.lifetime", "clock.retention", "clock.share", "clock.warning", "machine.default"].map((key) => ({ key, value: settings[key] ?? { "clock.lifetime": "8h", "clock.retention": "7d", "clock.share": "2h", "clock.warning": "15m", "machine.default": "local" }[key], source: key in settings ? "setting" : "built-in", describe: "" })) });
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
  machines = [];
  actionExit = 0;
  contract = 2;
  doctor = { data: { ok: true, manifest: "/work/shop-environment/agent-environment.yml", collisions: "on", findings: [], engine: null }, code: 0 };
  envs = [record({}), record({ id: "shop.feature-x", tree: "feature-x", slot: 1, port: 47101, url: "http://127.0.0.1:47101/", state: "stopped" })];
});
afterEach(cleanup);

describe("the window", () => {
  it("lists the selected environment's actions and runs one; a failing one shows its exit code and output; a shell is a terminal's", async () => {
    actionExit = 1;
    render(<App now={NOW} />);
    const panel = await screen.findByRole("region", { name: "Actions" });
    await waitFor(() => expect(within(panel).getAllByTestId("action-row")).toHaveLength(3));
    expect(calls.find((c) => c.args[0] === "actions")?.args).toEqual(["actions", "shop.main", "--machine", "local", "--json"]);
    expect(within(panel).queryByRole("button", { name: "Run shell" })).toBeNull();
    expect(within(panel).getByText("needs a terminal: agent-environment run shop.main shell")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Run test" }));
    await waitFor(() => expect(within(panel).getByText("test ended with exit code 1.")).toBeTruthy());
    expect(within(panel).getByText(/FAILURES! Tests: 12/)).toBeTruthy();
    expect(calls.find((c) => c.args[0] === "run")).toEqual({ window: "main", args: ["run", "shop.main", "test", "--machine", "local", "--json"] });
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("lists the environments the CLI reports, read with status --all-machines --json", async () => {
    render(<App now={NOW} />);
    await waitFor(() => expect(screen.getAllByTestId("env-row")).toHaveLength(2));
    expect(calls.find((c) => c.args[0] === "status")).toEqual({ window: "main", args: ["status", "--all-machines", "--json"] });
    expect(screen.getByRole("button", { name: "shop.main" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "shop.feature-x" })).toBeTruthy();
    expect(screen.getByText("http://127.0.0.1:47100/")).toBeTruthy();
  });

  it("shows the three statements of the selected environment and its failing check, and still reads contract 1", async () => {
    const at = "2026-12-12T09:58:00Z";
    envs = [
      record({
        state: "degraded",
        reason: "check failed: /api/health (200 without the expected text)",
        sources: { repositories: [{ repository: "shop", path: "/work/shop/.worktrees/main", origin: "tree", head: "a1b2c3d4e5f6", dirty: true, role: "required" }], mounts: [], builds: [], plannedAt: at },
        reachable: { ok: true, at, detail: "every link and the gateway answered" },
        verified: { ok: false, at, checks: [{ path: "/api/health", required: true, ok: false, status: 200, detail: "200 without the expected text" }], detail: "failed: /api/health (200 without the expected text)" },
      }),
    ];
    const { unmount } = render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    expect(within(card).getByTestId("env-sources").textContent).toBe("Sourcesshop: this tree at a1b2c3d, uncommitted changes/work/shop/.worktrees/main");
    expect(within(card).getByTestId("env-reachable").textContent).toMatch(/^ReachableYes/);
    expect(within(card).getByTestId("env-verified").textContent).toMatch(/^VerifiedNo — \/api\/health: 200 without the expected text/);
    expect(within(card).getByTestId("env-failed-check").textContent).toBe("/api/health — status 200 — 200 without the expected text");
    unmount();
    contract = 1;
    envs = [record({})];
    render(<App now={NOW} />);
    const old = await screen.findByRole("region", { name: "Environment shop.main" });
    expect(within(old).queryByTestId("env-statements")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says not checked when the manifest names no checks", async () => {
    envs = [record({ reachable: { ok: true, at: "2026-12-12T09:58:00Z", detail: "every link and the gateway answered" }, verified: null })];
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    expect(within(card).getByTestId("env-verified").textContent).toBe("VerifiedNot checked: the project names no checks");
  });

  it("stops, extends and starts through the CLI with the environment's id, and reads again after", async () => {
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    fireEvent.click(within(card).getByRole("button", { name: "Extend" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["lifetime", "shop.main", "--extend", "1h", "--machine", "local", "--json"]));
    await waitFor(() => expect(screen.getByTestId("env-clock").textContent).toBe("Stops in 10 h 0 min"));
    fireEvent.click(within(screen.getByRole("region", { name: "Environment shop.main" })).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["stop", "shop.main", "--machine", "local", "--json"]));
    const stopped = await screen.findByRole("button", { name: "Start" });
    fireEvent.click(stopped);
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["start", "shop.main", "--detach", "--machine", "local", "--json"]));
    expect(calls.at(-1)?.args).toEqual(["status", "--all-machines", "--json"]);
  });

  it("starts a new environment with the lifetime the person picked, preset from the CLI's plan", async () => {
    render(<App now={NOW} />);
    await screen.findAllByTestId("env-row");
    fireEvent.click(screen.getByRole("button", { name: "Start new" }));
    fireEvent.change(screen.getByRole("textbox", { name: /^Manifest/ }), { target: { value: "/work/shop-environment/agent-environment.yml" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Tree" }), { target: { value: "feature-y" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const dialog = await screen.findByRole("dialog");
    expect(calls.map((c) => c.args)).toContainEqual(["plan", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-y", "--machine", "local", "--json"]);
    expect(within(dialog).getByTestId("env-start-default").textContent).toBe("Default (project): 4h");
    expect(within(dialog).queryByRole("radio", { name: "Until I stop it" })).toBeNull();
    fireEvent.change(within(dialog).getByRole("combobox", { name: "Duration" }), { target: { value: "2h" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Start" }));
    await waitFor(() => expect(screen.getAllByTestId("env-row")).toHaveLength(3));
    expect(calls.map((c) => c.args)).toContainEqual(["up", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-y", "--for", "2h", "--detach", "--machine", "local", "--json"]);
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
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["up", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-z", "--for", "never", "--detach", "--machine", "local", "--json"]));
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
    await waitFor(() => expect(calls).toContainEqual({ window: "tray", args: ["stop", "shop.main", "--machine", "local", "--json"] }));
    await screen.findByText("No environment is running.");
  });
});

// road-to-environments-wherever-they-run Phase 3: the window chooses and shows where.
describe("machines in the window", () => {
  it("an environment on another machine is acted on there, named on its card, and offers no Open", async () => {
    envs = [record({ machine: "local" }), record({ machine: "s1", url: "http://127.0.0.1:47100/" })];
    render(<App now={NOW} />);
    await waitFor(() => expect(screen.getAllByTestId("env-row")).toHaveLength(2));
    const rows = screen.getAllByTestId("env-row");
    fireEvent.click(within(rows[1] as HTMLElement).getByRole("button", { name: "shop.main" }));
    await waitFor(() => expect(screen.getByTestId("env-machine").textContent).toContain("s1"));
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["stop", "shop.main", "--machine", "s1", "--json"]));
  });

  it("the start dialog offers the installed machines, preselects the default, and starts there", async () => {
    machines = [
      { name: "box", ssh: "box", tier: "rented", installed: { version: "0.1.0", home: "/h" } },
      { name: "new", ssh: "new", tier: "own-site", installed: null },
    ];
    settings = { "machine.default": "box" };
    render(<App now={NOW} />);
    await screen.findAllByTestId("env-row");
    fireEvent.click(screen.getByRole("button", { name: "Start new" }));
    fireEvent.change(screen.getByRole("textbox", { name: /^Manifest/ }), { target: { value: "/work/shop-environment/agent-environment.yml" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Tree" }), { target: { value: "feature-m" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const select = (await screen.findByLabelText("Machine")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("box"));
    expect((within(select).getByRole("option", { name: /new/ }) as HTMLOptionElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["up", "--manifest", "/work/shop-environment/agent-environment.yml", "--tree", "feature-m", "--for", "4h", "--detach", "--machine", "box", "--json"]));
    expect(calls.some((c) => c.args[0] === "plan" && c.args.includes("box")), "the default lifetime is read here, so no tree is sent just to show it").toBe(false);
  });

  it("the machines page: a person adds, installs and makes a machine the default; uninstall never sends --data", async () => {
    caller = "person";
    render(<App now={NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "Machines" }));
    const form = await screen.findByRole("form", { name: "Add a machine" });
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "office" } });
    fireEvent.change(within(form).getByLabelText("SSH host"), { target: { value: "office-host" } });
    fireEvent.change(within(form).getByLabelText("Where it stands"), { target: { value: "own-site" } });
    fireEvent.click(within(form).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["machine", "add", "office", "--ssh", "office-host", "--tier", "own-site", "--json"]));
    const row = await screen.findByRole("listitem", { name: "Machine office" });
    fireEvent.click(within(row).getByRole("button", { name: "Install" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["machine", "install", "office", "--json"]));
    const installed = await screen.findByRole("listitem", { name: "Machine office" });
    fireEvent.click(await within(installed).findByRole("button", { name: "Make default" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["settings", "set", "machine.default", "office", "--json"]));
    fireEvent.click(within(await screen.findByRole("listitem", { name: "Machine office" })).getByRole("button", { name: "Uninstall …" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Uninstall office" })).getByRole("button", { name: "Uninstall" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["machine", "uninstall", "office", "--json"]));
    expect(calls.every((c) => !c.args.includes("--data"))).toBe(true);
  });

  it("for an agent the machines page only shows", async () => {
    machines = [{ name: "box", ssh: "box", tier: "rented", installed: null }];
    render(<App now={NOW} />);
    fireEvent.click(screen.getByRole("button", { name: "Machines" }));
    await screen.findByRole("listitem", { name: "Machine box" });
    expect(screen.queryByRole("form", { name: "Add a machine" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
  });
});

describe("the collision check and repair", () => {
  const doctorCalls = () => calls.filter((c) => c.args[0] === "doctor");

  it("reads the collision check once per card opening, with the record's manifest, never in the poll", async () => {
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    await waitFor(() => expect(within(card).getByTestId("env-collisions").textContent).toBe("No shared service names"));
    expect(doctorCalls().map((c) => c.args)).toEqual([["doctor", "--collisions", "--manifest", "/work/shop-environment/agent-environment.yml", "--json"]]);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(calls.filter((c) => c.args[0] === "status").length).toBeGreaterThan(1));
    expect(doctorCalls()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "shop.feature-x" }));
    await screen.findByRole("region", { name: "Environment shop.feature-x" });
    await waitFor(() => expect(doctorCalls()).toHaveLength(2));
  });

  it("an answer with a finding exits 1 and is a reading: its lines are on the card", async () => {
    doctor = {
      code: 1,
      data: { ok: false, manifest: "/work/shop-environment/agent-environment.yml", collisions: "on", engine: null, findings: [{ check: "alias-collision", alias: "db", network: "shared-net", projects: ["ae-shop-0", "other"], services: ["db"], environments: ["shop.main"] }] },
    };
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    await waitFor(() => expect(within(card).getByText("db on shared-net: answered by ae-shop-0, other")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a reading it could not make says so, and is not an error of the window", async () => {
    doctor = "garbage";
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    await waitFor(() => expect(within(card).getByTestId("env-collisions").textContent).toBe("Collision check could not be read"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("an environment on another machine is not checked: doctor reads only this one", async () => {
    envs = [record({ machine: "s1" })];
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    await waitFor(() => expect(calls.some((c) => c.args[0] === "status")).toBe(true));
    expect(within(card).queryByTestId("env-collisions")).toBeNull();
    expect(doctorCalls()).toHaveLength(0);
  });

  it("repairs a part whose link is broken on its machine, says so, and reads again", async () => {
    envs = [record({ links: [{ from: "web", to: "api", ok: false, detail: "no answer" }] })];
    render(<App now={NOW} />);
    const card = await screen.findByRole("region", { name: "Environment shop.main" });
    const statusBefore = calls.filter((c) => c.args[0] === "status").length;
    fireEvent.click(within(card).getByRole("button", { name: "Repair api" }));
    await waitFor(() => expect(calls.map((c) => c.args)).toContainEqual(["repair", "shop.main", "api", "--machine", "local", "--json"]));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("api recreated."));
    await waitFor(() => expect(calls.filter((c) => c.args[0] === "status").length).toBeGreaterThan(statusBefore));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Environment shop.main" })).queryByRole("button", { name: "Repair api" })).toBeNull());
  });
});
