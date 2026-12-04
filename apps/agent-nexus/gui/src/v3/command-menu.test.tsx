import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: async () => {} }));

import { setLangForTests, t } from "../i18n/index.js";
import { commandMenu } from "./command-menu.js";
import { LinkScope } from "./markdown/link-menu.js";
import { Markdown } from "./markdown/Markdown.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("commandMenu", () => {
  it("heads with the command, then run, put in the prompt, copy", () => {
    const on = { run: vi.fn(), insert: vi.fn(), copy: vi.fn() };
    const items = commandMenu("make probe", on);
    expect(items[0]!.note).toBe("! make probe");
    expect(items.slice(1).map((i) => i.id)).toEqual(["run", "insert", "copy"]);
    items[1]!.onClick?.();
    items[2]!.onClick?.();
    items[3]!.onClick?.();
    expect([on.run, on.insert, on.copy].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
  });

  it("is in the person's language", () => {
    setLangForTests("de");
    expect(commandMenu("ls", { run() {}, insert() {}, copy() {} })[1]!.label).toBe("In dieser Sitzung ausführen");
  });
});

describe("the chat's play button", () => {
  const play = () => screen.queryAllByRole("button", { name: t("ui.command.play") });

  it("asks the chat's agent to run an inline `! <command>`", () => {
    const run = vi.fn();
    render(
      <LinkScope runCommand={run}>
        <Markdown source={"Type `! /tmp/probe.sh /Users/me/.env` in the prompt."} />
      </LinkScope>,
    );
    expect(play()).toHaveLength(1);
    fireEvent.click(play()[0]!);
    expect(run).toHaveBeenCalledWith("/tmp/probe.sh /Users/me/.env");
  });

  it("is on a one-line `! <command>` block, beside its copy button", () => {
    const run = vi.fn();
    render(
      <LinkScope runCommand={run}>
        <Markdown source={"```sh\n! gcloud auth login\n```"} />
      </LinkScope>,
    );
    fireEvent.click(play()[0]!);
    expect(run).toHaveBeenCalledWith("gcloud auth login");
  });

  it("is not on other code, nor where no chat takes the message, nor while the message is live", () => {
    const { rerender } = render(
      <LinkScope runCommand={() => {}}>
        <Markdown source={"Run `ls` or `!ls`.\n\n```sh\n! a\n! b\n```"} />
      </LinkScope>,
    );
    expect(play()).toHaveLength(0);
    rerender(
      <LinkScope runCommand={() => {}}>
        <Markdown source={"See [`! ls`](https://example.com/x)."} />
      </LinkScope>,
    );
    expect(play()).toHaveLength(0);
    rerender(<Markdown source={"Type `! ls`."} />);
    expect(play()).toHaveLength(0);
    rerender(
      <LinkScope runCommand={() => {}}>
        <Markdown live source={"Type `! ls`."} />
      </LinkScope>,
    );
    expect(play()).toHaveLength(0);
  });
});
