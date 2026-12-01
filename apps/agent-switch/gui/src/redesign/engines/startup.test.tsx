import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { emptyViewModel } from "../../vm/load.js";
import { ASProvider } from "../../vm/store.js";
import { otherProductRefusal, useStartupEngines } from "./startup.js";

const h = vi.hoisted(() => ({ calls: [] as unknown[], refuse: null as string | null, shared: 0, autostart: 0 }));
vi.mock("../../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../../ipc.js")>()),
  bridgeStatus: async () => ({ active: false, nexus: null }),
  activateCli: async (opts?: unknown) => {
    h.calls.push(opts);
    if (h.refuse) throw new Error(h.refuse);
    return { cli: "/x/dist/index.js", service: "unchanged" };
  },
  applyAutostartDefault: async () => {
    h.autostart++;
    return { state: "unset" };
  },
  setMinimizeToDock: async () => {},
  shareStatus: async () => {
    h.shared++;
    return { active: false, profiles: [] };
  },
}));

function Host({ seen }: { seen?: (m: string | null | undefined) => void }) {
  const refused = useStartupEngines();
  seen?.(refused);
  return null;
}

const ready = () => ({ ...emptyViewModel(0), readiness: "ready" as const });

beforeEach(() => {
  h.calls = [];
  h.refuse = null;
  h.shared = 0;
  h.autostart = 0;
});
afterEach(cleanup);

describe("startup", () => {
  it("claims terminals and the service for this window's CLI once per start, and only as --auto", async () => {
    const { rerender } = render(
      <ASProvider initial={emptyViewModel(0)}>
        <Host />
      </ASProvider>,
    );
    rerender(
      <ASProvider initial={emptyViewModel(0)}>
        <Host />
      </ASProvider>,
    );
    await waitFor(() => expect(h.calls).toEqual([{ auto: true }]));
  });

  it("after a successful claim, applies the launch-at-login default and reconciles shared setup", async () => {
    render(
      <ASProvider initial={ready()}>
        <Host />
      </ASProvider>,
    );
    await waitFor(() => expect(h.shared).toBeGreaterThan(0));
    expect(h.autostart).toBe(1);
  });

  it("with the other product installed, reports the refusal and neither sets launch-at-login nor touches shared setup", async () => {
    h.refuse = "migrated 1 profile\nerror: Agent Nexus is installed for this user. Only one of Agent Switch and Agent Nexus can be installed.";
    let last: string | null | undefined = null;
    render(
      <ASProvider initial={ready()}>
        <Host seen={(m) => (last = m)} />
      </ASProvider>,
    );
    await waitFor(() => expect(last).toMatch(/^Agent Nexus is installed for this user/));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.shared).toBe(0);
    expect(h.autostart).toBe(0);
  });

  it("only a refusal for the other product blocks; any other activate error does not", () => {
    expect(otherProductRefusal(new Error("error: Agent Nexus is installed for this user. X"))).toMatch(/^Agent Nexus is installed/);
    expect(otherProductRefusal(new Error("error: something else broke"))).toBeNull();
  });

  it("a replace in progress and an owner record that cannot be read block too", () => {
    expect(otherProductRefusal(new Error("error: A replace of Agent Nexus with Agent Switch is in progress (x). Retry"))).toMatch(/^A replace of Agent Nexus/);
    expect(otherProductRefusal(new Error("error: Cannot verify ownership of /h/.agent-switch/owner.json. Nothing"))).toMatch(/^Cannot verify ownership/);
  });
});
