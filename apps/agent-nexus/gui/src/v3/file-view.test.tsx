/**
 * The read-only viewer (road-to-a-project-tree-that-keeps-its-references 1.3): nothing in a file runs.
 * verify: an HTML file shows as text. Markdown goes through the chat's renderer, raster images become a
 * `data:` image, an SVG is text, a credentials file shows nothing, and editing is "Open in…".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { FileReadJson } from "../ipc.js";
import { FileView, viewKind, type FileViewProps } from "./file-view.js";
import type { OpenTarget } from "./settings.js";

afterEach(cleanup);

const ROOT = "/code/app";
const file = (path: string, over: Partial<FileReadJson> = {}): FileReadJson => ({ schema: 1, root: ROOT, path, size: 20, mtimeMs: 0, encoding: "utf8", content: "", truncated: false, binary: false, secret: false, ...over });
const TARGETS: OpenTarget[] = [
  { target: "vscode", label: "VS Code", kind: "editor", installed: true },
  { target: "cursor", label: "Cursor", kind: "editor", installed: true },
  { target: "finder", label: "Finder", kind: "files", installed: true },
];

/** The element once it is there (waitFor retries only on a throw). */
const present = (sel: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) throw new Error(`no ${sel} yet`);
    return el;
  });

function view(path: string, r: FileReadJson | ((max?: number) => FileReadJson), over: Partial<FileViewProps> = {}) {
  const read = vi.fn(async (_root: string, _path: string, max?: number) => (typeof r === "function" ? r(max) : r));
  const on = { open: vi.fn(), copy: vi.fn() };
  render(<FileView root={ROOT} path={path} read={read} targets={TARGETS} defaultTarget="cursor" on={on} {...over} />);
  return { read, on };
}

describe("1.3 the viewer runs nothing", () => {
  it("verify: an HTML file shows as text — its tags are characters, its script is never an element", async () => {
    const html = '<!doctype html><h1>Hi</h1><script>window.ran = true</script><img src=x onerror="window.ran=1">';
    const { container } = render(<></>);
    view("site/index.html", file("site/index.html", { content: html }));
    const pre = await present("[data-file-text]");
    expect(pre.textContent).toBe(html);
    expect(document.querySelector("[data-file-view] script")).toBeNull();
    expect(document.querySelector("[data-file-view] h1")).toBeNull();
    expect(document.querySelector("[data-file-view] img")).toBeNull();
    expect((window as unknown as { ran?: unknown }).ran).toBeUndefined();
    expect(container).toBeTruthy();
  });

  it("an SVG is text, not an image (it can carry script)", async () => {
    expect(viewKind("logo.svg")).toBe("text");
    view("logo.svg", file("logo.svg", { content: '<svg onload="alert(1)"></svg>' }));
    expect((await present("[data-file-text]")).textContent).toContain("<svg onload");
    expect(document.querySelector("[data-file-view] svg[onload]")).toBeNull();
  });

  it("Markdown is rendered through the chat's renderer; raw HTML in it stays text; Source shows the file", async () => {
    view("README.md", file("README.md", { content: "# Title\n\nSome **bold** text.\n\n<script>window.ran = 2</script>\n" }));
    const md = await present("[data-file-markdown]");
    expect(within(md as HTMLElement).getByRole("heading", { name: "Title" })).toBeTruthy();
    expect(md.querySelector("strong")?.textContent).toBe("bold");
    expect(md.querySelector("script")).toBeNull();
    expect((window as unknown as { ran?: unknown }).ran).toBeUndefined();
    fireEvent.click(screen.getByRole("radio", { name: "Source" }));
    expect(document.querySelector("[data-file-text]")!.textContent).toContain("# Title");
  });

  it("a raster image is read whole and drawn from a data: URL; nothing is fetched", async () => {
    const { read } = view("img/logo.png", (max) => file("img/logo.png", { encoding: "base64", binary: true, content: "iVBORw0KGgo=", size: 8, ...(max ? {} : { truncated: true }) }));
    const img = (await screen.findByRole("img", { name: "logo.png" })) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(read).toHaveBeenCalledWith(ROOT, "img/logo.png", 16 * 1024 * 1024);
  });

  it("a credentials file and a binary file show no content", async () => {
    view(".env", file(".env", { secret: true, content: null, encoding: null }));
    expect(await screen.findByText(/holds credentials/)).toBeTruthy();
    cleanup();
    view("app.bin", file("app.bin", { binary: true, encoding: "base64", content: "AAAA", size: 4 }));
    expect(await screen.findByText(/A binary file \(4 bytes\)/)).toBeTruthy();
  });

  it("a long file shows its start and offers the rest", async () => {
    const { read } = view("big.log", (max) => file("big.log", { content: max ? "all of it" : "start", truncated: !max, size: 3_000_000 }));
    await screen.findByText("start");
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    await screen.findByText("all of it");
    expect(read).toHaveBeenLastCalledWith(ROOT, "big.log", 16 * 1024 * 1024);
  });

  it("a refusal from the service is said in the window's language", async () => {
    view("link-out", { ok: false, error: "outside", message: "link-out is a link out of its root" } as unknown as FileReadJson);
    expect((await screen.findByRole("alert")).textContent).toBe("That goes through a link out of this checkout, or would leave a link pointing out of it; it is refused.");
  });
});

describe("1.3 editing is Open in…", () => {
  it("Open in… lists the installed editors; Reveal and Copy path work on the file", async () => {
    const { on } = view("src/a.ts", file("src/a.ts", { content: "x" }));
    await screen.findByText("x");
    expect(screen.getByText("read-only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Open in…/ }));
    const menu = screen.getByRole("menu", { name: "Open in…" });
    expect(within(menu).getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["VS Code", "Cursordefault"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Cursor/ }));
    expect(on.open).toHaveBeenCalledWith("cursor");
    fireEvent.click(screen.getByRole("button", { name: "Reveal in Finder" }));
    expect(on.open).toHaveBeenCalledWith("finder");
    fireEvent.click(screen.getByRole("button", { name: "Copy path" }));
    expect(on.copy).toHaveBeenCalledWith("/code/app/src/a.ts");
  });
});

describe("a reference opens the file at its line", () => {
  it("marks the line and scrolls to it in a text file", async () => {
    const scroll = vi.fn();
    const orig = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    try {
      view("src/a.php", file("src/a.php", { content: "one\r\ntwo\nthree\n" }), { line: 2 });
      const mark = await present("[data-line-mark]");
      expect(mark.textContent).toBe("two");
      expect(mark.getAttribute("data-line")).toBe("2");
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      expect(scroll.mock.instances[0]).toBe(mark);
    } finally {
      HTMLElement.prototype.scrollIntoView = orig;
    }
  });

  it("without a line the text is shown as before; a Markdown file with a line shows its source", async () => {
    view("a.txt", file("a.txt", { content: "x" }));
    await present("[data-file-text]");
    expect(document.querySelector("[data-line-mark]")).toBeNull();
    cleanup();
    view("README.md", file("README.md", { content: "# T\ntext" }), { line: 2 });
    expect((await present("[data-line-mark]")).textContent).toBe("text");
  });
});
