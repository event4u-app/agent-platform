import { describe, expect, it } from "vitest";

import { bangCommand, emptyPrompt, findBangCommands, MAX_COMMAND_ROWS, runCommandPrompt, safeCommand, shownCommand, type ScreenRow } from "./bang-commands.js";

/** A row from text, every cell in `fg` except the ranges in `paint` ([from, to) → colour). */
function row(text: string, opts: { wrapped?: boolean; paint?: [number, number, string][] } = {}): ScreenRow {
  const cells = [...text].map((ch, x) => ({ x, ch, fg: opts.paint?.find(([a, b]) => x >= a && x < b)?.[2] ?? "" }));
  return { cells, wrapped: !!opts.wrapped };
}

describe("bangCommand", () => {
  it("takes the command out of `! <command>`", () => {
    expect(bangCommand("! /tmp/probe.sh /Users/me/.env")).toBe("/tmp/probe.sh /Users/me/.env");
    expect(bangCommand("  !   gcloud auth login  ")).toBe("gcloud auth login");
  });

  it("is null for anything else", () => {
    expect(bangCommand("!ls")).toBeNull();
    expect(bangCommand("ls")).toBeNull();
    expect(bangCommand("! ")).toBeNull();
    expect(bangCommand("a ! b")).toBeNull();
  });

  it("refuses a command that would type more than one line", () => {
    expect(bangCommand("! ls\nrm -rf ~")).toBeNull();
    expect(bangCommand("! ls\u001b[A")).toBeNull();
    expect(safeCommand("echo\rhi")).toBeNull();
  });

  it("refuses a block that breaks the line, even with the ! alone on its own line", () => {
    expect(bangCommand("!\necho hi")).toBeNull();
    expect(bangCommand("! ls\n")).toBe("ls");
  });

  it("refuses characters that reorder or hide what the menu shows", () => {
    expect(bangCommand("! echo \u202Eabc")).toBeNull();
    expect(bangCommand("! rm\u200b -rf x")).toBeNull();
    expect(bangCommand("! echo \u2067x\u2069")).toBeNull();
  });
});

describe("shownCommand", () => {
  it("keeps a run of spaces as wide as it is typed", () => {
    expect(shownCommand("printf '%s' 'a  b'")).toBe("printf '%s' 'a \u00a0b'");
    expect(shownCommand("a b")).toBe("a b");
  });
});

describe("emptyPrompt", () => {
  it("is true for Claude Code's input with nothing in it", () => {
    expect(emptyPrompt("❯ ")).toBe(true);
    expect(emptyPrompt("│ >                │")).toBe(true);
  });

  it("is false for a draft, or a row that is not its input", () => {
    expect(emptyPrompt("❯ fix the tests")).toBe(false);
    expect(emptyPrompt("$ ")).toBe(false);
    expect(emptyPrompt("")).toBe(false);
  });
});

describe("runCommandPrompt", () => {
  it("asks the agent to run the command, fenced", () => {
    expect(runCommandPrompt("ls -la")).toBe("Run this command and show me what it prints:\n\n```sh\nls -la\n```");
  });

  it("throws for a command it must not send", () => {
    expect(() => runCommandPrompt("ls\nrm x")).toThrow();
  });
});

describe("findBangCommands", () => {
  it("takes a coloured command up to where the colour ends", () => {
    const line = "type ! gcloud auth login in the prompt";
    const found = findBangCommands([row(line, { paint: [[5, 24, "p:5"]] })], 80, 10);
    expect(found).toEqual([{ command: "gcloud auth login", start: { x: 5, y: 10 }, end: { x: 23, y: 10 } }]);
  });

  it("takes an uncoloured command to the end of its line, without the closing punctuation", () => {
    expect(findBangCommands([row("Run ! make probe.")], 80).map((c) => c.command)).toEqual(["make probe"]);
  });

  it("follows a line the terminal wrapped", () => {
    const rows = [row("Run ! /private/tmp/a"), row("/b/probe.sh .env", { wrapped: true })];
    const [c] = findBangCommands(rows, 20);
    expect(c).toEqual({ command: "/private/tmp/a/b/probe.sh .env", start: { x: 4, y: 0 }, end: { x: 15, y: 1 } });
  });

  it("follows a coloured run over a break the CLI made, with a space where it broke between words", () => {
    const rows = [row("  type ! /tmp/probe.sh", { paint: [[7, 22, "p:5"]] }), row("  /Users/me/.env - then", { paint: [[2, 16, "p:5"]] })];
    expect(findBangCommands(rows, 30).map((c) => c.command)).toEqual(["/tmp/probe.sh /Users/me/.env"]);
  });

  it("never joins two lines printed one under the other in the same colour", () => {
    const rows = [row("! echo ok", { paint: [[0, 9, "p:5"]] }), row("&& echo extra", { paint: [[0, 13, "p:5"]] })];
    expect(findBangCommands(rows, 80).map((c) => c.command)).toEqual(["echo ok"]);
  });

  it("keeps a space the terminal wrapped at the row's last column", () => {
    const rows = [row("! echo "), row("hi", { wrapped: true })];
    expect(findBangCommands(rows, 7).map((c) => c.command)).toEqual(["echo hi"]);
  });

  it("offers nothing for a command longer than it may run, never a part of it", () => {
    const rows = [row("! aaaa"), ...Array.from({ length: MAX_COMMAND_ROWS }, () => row("bbbbbb", { wrapped: true }))];
    expect(findBangCommands(rows, 6)).toEqual([]);
  });

  it("ends a command on a wide character's second column", () => {
    const r: ScreenRow = { wrapped: false, cells: [{ x: 0, ch: "!", fg: "" }, { x: 1, ch: " ", fg: "" }, { x: 2, ch: "界", fg: "", w: 2 }] };
    expect(findBangCommands([r], 80)[0]!.end).toEqual({ x: 3, y: 0 });
  });

  it("joins without a space where a coloured run filled the row (a word cut in two)", () => {
    const rows = [row("! /private/tmp/abc", { paint: [[0, 18, "p:5"]] }), row("def/x.sh", { paint: [[0, 8, "p:5"]] })];
    expect(findBangCommands(rows, 18).map((c) => c.command)).toEqual(["/private/tmp/abcdef/x.sh"]);
  });

  it("does not follow an uncoloured line into the next row", () => {
    expect(findBangCommands([row("Run ! ls"), row("and then more")], 80).map((c) => c.command)).toEqual(["ls"]);
  });

  it("ignores ! inside a word, without a space after it, or alone", () => {
    expect(findBangCommands([row("wow! that"), row("x != y"), row("!ls"), row("!   ")], 80)).toEqual([]);
  });

  it("finds two coloured commands on one row", () => {
    const line = "! ls or ! pwd here";
    const found = findBangCommands([row(line, { paint: [[0, 4, "p:5"], [8, 13, "p:5"]] })], 80);
    expect(found.map((c) => c.command)).toEqual(["ls", "pwd"]);
  });

  it("finds the command after a prompt mark", () => {
    expect(findBangCommands([row("❯ ! git status")], 80).map((c) => c.command)).toEqual(["git status"]);
  });
});
