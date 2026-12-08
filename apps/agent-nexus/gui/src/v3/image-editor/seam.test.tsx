/** The editor's seam (roadmap road-to-one-bar-for-launch-copy-drop-and-shot, C1 and step 7.1): the folder reaches the
 *  rest of Nexus only through `host.tsx`, so a later standalone host is a host — it passes its own pieces through
 *  `EditorHostProvider` — and not an extraction. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { ImageEditor } from "./ImageEditor.js";
import { EditorHostProvider, type EditorHost } from "./host.js";

// Read through Vite (no @types/node in this browser bundle's typecheck), as i18n/lint.test does.
const SOURCES = import.meta.glob(["./*.ts", "./*.tsx", "!./*.test.ts", "!./*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** Every module specifier a file imports or re-exports, dynamic ones included. */
function specifiers(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
  const out: string[] = [];
  for (const re of [/\bfrom\s*["'`]([^"'`]+)["'`]/g, /\bimport\s*["'`]([^"'`]+)["'`]/g, /\bimport\s*\(\s*["'`]?([^"'`)]+)["'`]?\s*\)/g, /\brequire\s*\(\s*["'`]?([^"'`)]+)["'`]?\s*\)/g]) {
    for (const m of code.matchAll(re)) out.push(m[1]!.trim());
  }
  return out;
}

/** A relative specifier that leaves the folder: anything but `./name`. */
const leaves = (spec: string) => spec.startsWith(".") && !/^\.\/[^/]+$/.test(spec);

describe("the image editor's seam", () => {
  it("only host.tsx imports from outside the folder, and only the four pieces the interface names plus the translation layer", () => {
    const files = Object.keys(SOURCES);
    expect(files).toContain("./ImageEditor.tsx");
    expect(files).toContain("./host.tsx");
    const outside = files.flatMap((f) => specifiers(SOURCES[f]!).filter(leaves).map((s) => `${f}: ${s}`));
    expect(outside.filter((s) => !s.startsWith("./host.tsx: "))).toEqual([]);
    expect(outside.map((s) => s.replace("./host.tsx: ", "")).sort()).toEqual(["../../i18n/index.js", "../../ui/Button.js", "../../ui/Typography.js", "../workbench.js"]);
  });

  it("the scanner sees every import form that leaves the folder", () => {
    const flagged = (src: string) => specifiers(src).filter(leaves);
    expect(flagged(`import { cn } from "../../lib/utils.js";`)).toEqual(["../../lib/utils.js"]);
    expect(flagged(`export { x } from '../workbench.js';`)).toEqual(["../workbench.js"]);
    expect(flagged(`const m = await import("../chat.js");`)).toEqual(["../chat.js"]);
    expect(flagged(`import "./sub/x.js";`)).toEqual(["./sub/x.js"]);
    expect(flagged(`import { a } from "./annotate.js"; import React from "react";`)).toEqual([]);
  });
});

describe("another host renders the editor", () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), clear: () => map.clear() });
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    vi.stubGlobal(
      "Image",
      class {
        naturalWidth = 400;
        naturalHeight = 300;
        decoding = "auto";
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_: string) {
          queueMicrotask(() => this.onload?.());
        }
      },
    );
    const ctx = new Proxy({}, { get: (_t, k) => (k === "canvas" ? { width: 400, height: 300 } : () => undefined), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("with its own buttons, keys and bar, and none of Nexus's", async () => {
    const used = new Set<string>();
    const host: EditorHost = {
      Button: ({ variant: _v, size: _s, ...p }) => {
        used.add("Button");
        return <button type="button" data-host="b" {...p} />;
      },
      IconButton: ({ label, active, badge: _b, children, ...p }) => {
        used.add("IconButton");
        return (
          <button type="button" data-host="ib" aria-label={label} aria-pressed={active} {...p}>
            {children}
          </button>
        );
      },
      Kbd: ({ children }: { children: ReactNode }) => {
        used.add("Kbd");
        return <kbd data-host="k">{children}</kbd>;
      },
      SubviewBar: ({ parentTitle, onBack, label, children }) => {
        used.add("SubviewBar");
        return (
          <div data-host="bar">
            <button type="button" onClick={onBack}>
              host back {parentTitle}
            </button>
            <span>{label}</span>
            {children}
          </div>
        );
      },
    };
    const onBack = vi.fn();
    render(
      <EditorHostProvider host={host}>
        <ImageEditor src="data:image/png;base64,iVBORw==" name="shot.png" parentTitle="Elsewhere" onBack={onBack} onSend={vi.fn()} />
      </EditorHostProvider>,
    );
    await waitFor(() => expect(screen.getByLabelText("Image canvas")).toBeTruthy());
    expect(document.querySelector("[data-subview-bar]")).toBeNull();
    expect(document.querySelector('[data-host="bar"]')).toBeTruthy();
    expect([...used].sort()).toEqual(["Button", "IconButton", "Kbd", "SubviewBar"]);
    fireEvent.click(screen.getByRole("button", { name: "host back Elsewhere" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
