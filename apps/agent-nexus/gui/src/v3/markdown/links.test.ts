import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: async () => {} }));

import { investigatePrompt, splitLinks } from "./links.js";
import { parseMarkdown } from "./parse.js";
import type { Block, Inline } from "./nodes.js";

const hrefs = (text: string) => splitLinks(text).flatMap((p) => (p.t === "link" ? [p.href] : []));

describe("splitLinks — bare URLs in plain text (user messages)", () => {
  it("keeps every character: the parts joined give the text back", () => {
    const text = "see https://a.b/x, then (https://c.d/y) and done.";
    expect(splitLinks(text).map((p) => p.v).join("")).toBe(text);
  });

  it.each([
    ["Look at https://example.com/a.", ["https://example.com/a"]],
    ["Two: https://a.b/x, https://c.d/y; end", ["https://a.b/x", "https://c.d/y"]],
    ["(see https://en.wikipedia.org/wiki/Foo_(bar))", ["https://en.wikipedia.org/wiki/Foo_(bar)"]],
    ["(see https://a.b/x)", ["https://a.b/x"]],
    ["quoted \"https://a.b/q?x=1&y=2\"!", ["https://a.b/q?x=1&y=2"]],
    ["HTTP://EXAMPLE.COM/Up?", ["http://example.com/Up"]],
    ["at <https://a.b/c> here", ["https://a.b/c"]],
    ["line\nhttps://a.b/1\nhttps://a.b/2", ["https://a.b/1", "https://a.b/2"]],
  ])("%j → %j", (text, want) => expect(hrefs(text)).toEqual(want));

  it.each([
    "javascript:alert(1)",
    "file:///etc/passwd",
    "data:text/html,<script>alert(1)</script>",
    "ftp://a.b/c",
    "https://",
    "no link here",
    "mailto:a@b.c",
  ])("%j has no link", (text) => expect(hrefs(text)).toEqual([]));

  it("a URL hidden inside a word is not taken (xhttps://…)", () => {
    expect(hrefs("xhttps://a.b/c")).toEqual([]);
  });
});

describe("markdown links — what the assistant's text becomes", () => {
  const links = (src: string) => {
    const out: string[] = [];
    const walk = (xs: readonly Inline[]) => xs.forEach((x) => (x.t === "link" ? out.push(x.href) : "c" in x && walk(x.c)));
    const blocks = (bs: readonly Block[]) => bs.forEach((b) => ("c" in b ? walk(b.c) : b.t === "list" ? b.items.forEach((i) => blocks(i.blocks)) : b.t === "quote" ? blocks(b.blocks) : undefined));
    blocks(parseMarkdown(src));
    return out;
  };

  it("bare URLs drop trailing punctuation; markdown links keep their target; unsafe schemes are no links", () => {
    expect(links("Done, see https://example.com/pr/1.")).toEqual(["https://example.com/pr/1"]);
    expect(links("[docs](https://example.com/a_b) and [x](javascript:alert(1)) and [f](file:///etc/passwd)")).toEqual(["https://example.com/a_b"]);
    expect(links("- item https://a.b/c, more")).toEqual(["https://a.b/c"]);
  });
});

describe("investigatePrompt", () => {
  it("names the link once, on its own line, and asks for what it is and what is relevant", () => {
    const p = investigatePrompt("https://example.com/a");
    expect(p).toContain("\nhttps://example.com/a\n");
    expect(p.split("https://example.com/a")).toHaveLength(2);
    expect(p).toMatch(/fetch|read/i);
    expect(p).toMatch(/relevant/i);
  });

  it("is only ever built for a safe link", () => {
    expect(() => investigatePrompt("javascript:alert(1)")).toThrow();
  });
});
