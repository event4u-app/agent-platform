/** 8.2/8.3: nothing loads by itself in the GUI — a planted image URL in agent or mail text makes no request. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Markdown } from "./markdown/Markdown.js";
import { Bubble } from "./chat.js";
import { localImage } from "./local-image.js";

afterEach(cleanup);

const PLANTED = "https://tracker.example/pixel.png?u=owner";

describe("no remote images", () => {
  it("markdown and raw HTML images in agent text render as text, never as <img>", () => {
    const { container } = render(<Markdown source={`See ![chart](${PLANTED}) and <img src="${PLANTED}">.`} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[src], [srcset], [style*='url(']")).toBeNull();
  });

  it("a chat bubble shows only local images (data:, blob:); a remote one is never put in an <img>", () => {
    const { container } = render(<Bubble images={2} shots={[PLANTED, "data:image/png;base64,iVBORw0KGgo="]}>hi</Bubble>);
    const srcs = [...container.querySelectorAll("img")].map((i) => i.getAttribute("src"));
    expect(srcs).toEqual(["data:image/png;base64,iVBORw0KGgo="]);
  });

  it("localImage keeps data: and blob: and drops everything that would make a request", () => {
    expect(localImage("data:image/png;base64,AAA")).toBe("data:image/png;base64,AAA");
    expect(localImage("blob:http://localhost/abc")).toBe("blob:http://localhost/abc");
    for (const bad of [PLANTED, "http://x.example/a.png", "//x.example/a.png", "file:///etc/passwd", " https://x.example", "javascript:alert(1)", "data:text/html,<script>"]) expect(localImage(bad)).toBeNull();
  });
});
