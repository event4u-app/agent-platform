import { describe, expect, it, vi } from "vitest";
import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm";

import { bindBangLinks } from "./terminal-bang-links.js";

/** A terminal whose buffer holds `lines`; cells in [from, to) of a line are drawn in palette colour 5. */
function fakeTerm(lines: { text: string; paint?: [number, number]; wrapped?: boolean }[], cols = 60) {
  let provider: ILinkProvider | null = null;
  const term = {
    cols,
    clearSelection: vi.fn(),
    registerLinkProvider: (p: ILinkProvider) => ((provider = p), { dispose: () => (provider = null) }),
    buffer: {
      active: {
        getLine: (y: number) => {
          const l = lines[y];
          if (!l) return undefined;
          return {
            length: l.text.length,
            isWrapped: !!l.wrapped,
            getCell: (x: number) => {
              const coloured = !!l.paint && x >= l.paint[0] && x < l.paint[1];
              return { getWidth: () => 1, getChars: () => l.text[x] ?? "", isFgDefault: () => !coloured, getFgColorMode: () => 1, getFgColor: () => 5 };
            },
          };
        },
      },
    },
  };
  const links = (line: number) =>
    new Promise<ILink[] | undefined>((done) => {
      provider!.provideLinks(line, done);
    });
  return { term: term as unknown as Terminal, links, provider: () => provider };
}

describe("bindBangLinks", () => {
  it("links a coloured `! <command>`, also from the row it runs onto", async () => {
    const f = fakeTerm([
      { text: "  type ! /tmp/probe.sh", paint: [7, 22] },
      { text: "  /Users/me/.env - then", paint: [2, 16] },
    ], 30);
    bindBangLinks(f.term, document.createElement("div"), () => {});
    const [a] = (await f.links(1))!;
    expect(a!.text).toBe("/tmp/probe.sh /Users/me/.env");
    expect(a!.range).toEqual({ start: { x: 8, y: 1 }, end: { x: 16, y: 2 } });
    expect((await f.links(2))![0]!.text).toBe("/tmp/probe.sh /Users/me/.env");
  });

  it("has no link on a row without one", async () => {
    const f = fakeTerm([{ text: "nothing to run here" }]);
    bindBangLinks(f.term, document.createElement("div"), () => {});
    expect(await f.links(1)).toBeUndefined();
  });

  it("opens the menu on a click, and on a right-click while the pointer is on the command", async () => {
    const f = fakeTerm([{ text: "Run ! make probe" }]);
    const host = document.createElement("div");
    const pick = vi.fn();
    bindBangLinks(f.term, host, pick);
    const [link] = (await f.links(1))!;
    link!.activate(new MouseEvent("click", { clientX: 3, clientY: 4 }), link!.text);
    expect(pick).toHaveBeenLastCalledWith("make probe", { x: 3, y: 4 });

    const outside = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    host.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(false);
    expect(pick).toHaveBeenCalledTimes(1);

    link!.hover!(new MouseEvent("mousemove"), link!.text);
    const on = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 7, clientY: 8 });
    host.dispatchEvent(on);
    expect(on.defaultPrevented).toBe(true);
    expect(pick).toHaveBeenLastCalledWith("make probe", { x: 7, y: 8 });

    const keyed = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    host.dispatchEvent(keyed);
    expect(keyed.defaultPrevented).toBe(false);
    expect(pick).toHaveBeenCalledTimes(2);

    link!.leave!(new MouseEvent("mouseleave"), link!.text);
    const after = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 7, clientY: 8 });
    host.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it("undoes itself", () => {
    const f = fakeTerm([{ text: "x" }]);
    const host = document.createElement("div");
    const pick = vi.fn();
    bindBangLinks(f.term, host, pick).dispose();
    expect(f.provider()).toBeNull();
  });
});
