import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

import boardCss from "./board.css?raw";
import { MOTION_KEY, setMotionFlag } from "../../settings-store.js";
import { ArenaBoard } from "./ArenaBoard.js";
import { CouncilBoard } from "./CouncilBoard.js";
import { WorkflowBoard } from "./WorkflowBoard.js";
import type { BracketView, CouncilView } from "./types.js";

const map = new Map<string, string>();
beforeEach(() => {
  map.clear();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
});
afterEach(cleanup);

const bracket: BracketView = { run: "demo", dir: "d", tier: "S1", round: 1, phase: "judging", champion: null, log: [], lines: [], matches: [] };
const council: CouncilView = { name: "c", kind: "run", ask: "?", members: [], seats: [], rounds: [], absent: [], open: false };
const roots = (c: HTMLElement) => c.querySelector(".ab-board");

describe("the boards carry the one motion setting", () => {
  it("off puts data-motion=off on each board root, and a change reaches an open board", () => {
    map.set(MOTION_KEY, "off");
    const a = render(<ArenaBoard view={bracket} />);
    expect(roots(a.container)?.getAttribute("data-motion")).toBe("off");
    const c = render(<CouncilBoard council={council} />);
    expect(roots(c.container)?.getAttribute("data-motion")).toBe("off");
    const w = render(
      <WorkflowBoard runs={[{ runId: "r", name: "n", status: "running", phases: [], agents: [], resumed: false }]} />,
    );
    expect(roots(w.container)?.getAttribute("data-motion")).toBe("off");
    act(() => setMotionFlag("on"));
    expect(roots(a.container)?.getAttribute("data-motion")).toBe("on");
    map.delete(MOTION_KEY);
    act(() => void window.dispatchEvent(new Event("storage")));
    expect(roots(a.container)?.getAttribute("data-motion")).toBe("auto");
  });
});

describe("the header's live dot obeys the motion setting outside the board root", () => {
  it("sets data-motion on the document root while a board is open, and takes it away on close", () => {
    map.set(MOTION_KEY, "off");
    const a = render(<ArenaBoard view={bracket} />);
    expect(document.documentElement.getAttribute("data-motion")).toBe("off");
    act(() => setMotionFlag("on"));
    expect(document.documentElement.getAttribute("data-motion")).toBe("on");
    a.unmount();
    expect(document.documentElement.hasAttribute("data-motion")).toBe(false);
  });
  it("board.css stops .ab-pulse by the root attribute", () => {
    const css = boardCss.replace(/\r\n/g, "\n");
    expect(css).toMatch(/:root\[data-motion="off"\] \.ab-pulse[^{]*\{[^}]*animation:\s*none/);
  });
});
