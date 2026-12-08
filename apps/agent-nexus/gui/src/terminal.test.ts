import { describe, it, expect, vi } from "vitest";
import { attachTerminal, bufferText, type TermBackend, type TerminalLike, type TermEvent } from "./terminal.js";

/** A fake terminal capturing writes + the onData callback. */
function fakeTerm() {
  const writes: string[] = [];
  let dataCb: (d: string) => void = () => {};
  const term: TerminalLike = {
    rows: 24,
    cols: 80,
    write: (d) => writes.push(d),
    onData: (cb) => (dataCb = cb),
  };
  return { term, writes, type: (d: string) => dataCb(d) };
}

/** A fake backend that captures the event sink so tests can push pty output. */
function fakeBackend(id = 7) {
  let sink: (e: TermEvent) => void = () => {};
  const calls = { open: [] as any[], write: [] as any[], resize: [] as any[], close: [] as any[] };
  const backend: TermBackend = {
    open: vi.fn(async (args, rows, cols, onEvent) => {
      calls.open.push({ args, rows, cols });
      sink = onEvent;
      return id;
    }),
    write: vi.fn(async (i, d) => void calls.write.push({ i, d })),
    resize: vi.fn(async (i, r, c) => void calls.resize.push({ i, r, c })),
    close: vi.fn(async (i) => void calls.close.push({ i })),
  };
  return { backend, calls, emit: (e: TermEvent) => sink(e) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("attachTerminal", () => {
  it("opens the pty with the args + terminal size", async () => {
    const { term } = fakeTerm();
    const { backend, calls } = fakeBackend();
    attachTerminal(term, backend, ["add", "work", "--provider", "codex"], () => {});
    await flush();
    expect(calls.open[0]).toEqual({ args: ["add", "work", "--provider", "codex"], rows: 24, cols: 80 });
  });

  it("writes pty output into the terminal", async () => {
    const { term, writes } = fakeTerm();
    const { backend, emit } = fakeBackend();
    attachTerminal(term, backend, ["run", "work"], () => {});
    await flush();
    emit({ kind: "data", data: "hello\r\n" });
    expect(writes).toEqual(["hello\r\n"]);
  });

  it("forwards keystrokes to the pty once opened", async () => {
    const { term, type } = fakeTerm();
    const { backend, calls } = fakeBackend(42);
    attachTerminal(term, backend, ["run", "work"], () => {});
    await flush(); // let open() resolve so the id is known
    type("l");
    type("s");
    expect(calls.write).toEqual([{ i: 42, d: "l" }, { i: 42, d: "s" }]);
  });

  it("does not forward keystrokes before the pty is open (no id yet)", () => {
    const { term, type } = fakeTerm();
    const { backend, calls } = fakeBackend();
    attachTerminal(term, backend, ["run", "work"], () => {});
    type("x"); // open() not resolved yet
    expect(calls.write).toEqual([]);
  });

  it("calls onExit when the process ends", async () => {
    const { term } = fakeTerm();
    const { backend, emit } = fakeBackend();
    const onExit = vi.fn();
    attachTerminal(term, backend, ["add", "work"], onExit);
    await flush();
    emit({ kind: "exit", code: 0 });
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it("resize + dispose drive the backend; dispose closes exactly the open session", async () => {
    const { term } = fakeTerm();
    const { backend, calls } = fakeBackend(9);
    const ctrl = attachTerminal(term, backend, ["run", "work"], () => {});
    await flush();
    ctrl.resize(30, 100);
    expect(calls.resize).toEqual([{ i: 9, r: 30, c: 100 }]);
    await ctrl.dispose();
    expect(calls.close).toEqual([{ i: 9 }]);
  });

  it("suppresses onExit fired during teardown", async () => {
    const { term } = fakeTerm();
    const { backend, emit } = fakeBackend();
    const onExit = vi.fn();
    const ctrl = attachTerminal(term, backend, ["run", "work"], onExit);
    await flush();
    await ctrl.dispose();
    emit({ kind: "exit", code: null }); // exit racing with teardown
    expect(onExit).not.toHaveBeenCalled();
  });

  it("reports a failed term_open through onError instead of an unhandled rejection", async () => {
    const { term } = fakeTerm();
    const { backend } = fakeBackend();
    backend.open = vi.fn(async () => {
      throw new Error("pty spawn failed");
    });
    const onError = vi.fn();
    const onExit = vi.fn();
    const ctrl = attachTerminal(term, backend, ["run", "work"], onExit, onError);
    await flush();
    expect(onError).toHaveBeenCalledWith("pty spawn failed");
    expect(onExit).not.toHaveBeenCalled();
    await ctrl.dispose();
    expect(backend.close).not.toHaveBeenCalled();
  });

  it("does not report an open failure after dispose", async () => {
    const { term } = fakeTerm();
    const { backend } = fakeBackend();
    let reject: (e: unknown) => void = () => {};
    backend.open = vi.fn(() => new Promise<number>((_, r) => (reject = r)));
    const onError = vi.fn();
    const ctrl = attachTerminal(term, backend, ["run"], () => {}, onError);
    const disposed = ctrl.dispose();
    reject("gone");
    await disposed;
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("bufferText (road-to-a-chat-that-reads-well 3.2)", () => {
  const buf = (rows: [text: string, wrapped?: boolean][]) => ({
    length: rows.length,
    getLine: (y: number) => {
      const r = rows[y];
      return r && { isWrapped: !!r[1], translateToString: () => r[0] };
    },
  });

  it("joins wrapped rows, keeps blank rows inside, trims trailing spaces and trailing blank rows", () => {
    const b = buf([["> run the tests   "], [""], ["● Bash(npm test -- src/v3/markdown/parse.te"], ["st.ts)", true], ["  ⎿  29 passed   "], ["   "], [""]]);
    expect(bufferText(b)).toBe("> run the tests\n\n● Bash(npm test -- src/v3/markdown/parse.test.ts)\n  ⎿  29 passed");
  });

  it("an empty buffer is an empty string", () => {
    expect(bufferText(buf([]))).toBe("");
    expect(bufferText(buf([[""], ["  "]]))).toBe("");
  });
});

describe("the pty always ends up at the terminal's size (the shifted input line)", () => {
  it("a resize before the pty is open is applied once it opens", async () => {
    const { term } = fakeTerm();
    const { backend, calls } = fakeBackend();
    const ctrl = attachTerminal(term, backend, ["host", "attach", "k"], () => {});
    ctrl.resize(30, 132); // the fit after the font loaded, while term_open is still running
    await flush();
    expect(calls.open[0]).toMatchObject({ rows: 24, cols: 80 });
    expect(calls.resize).toEqual([{ i: 7, r: 30, c: 132 }]);
  });
  it("no extra resize when the size did not change before opening", async () => {
    const { term } = fakeTerm();
    const { backend, calls } = fakeBackend();
    const ctrl = attachTerminal(term, backend, ["x"], () => {});
    ctrl.resize(24, 80);
    await flush();
    expect(calls.resize).toEqual([]);
  });
});

describe("the sign-in escape (Agent Nexus's own sign-in window)", () => {
  const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

  it("parses open, nav and close; anything else is no request", async () => {
    const { parseSignInEscape } = await import("./terminal.js");
    expect(parseSignInEscape(`open;${b64("https://claude.ai/oauth/authorize?x=1")}`)).toEqual({ op: "open", url: "https://claude.ai/oauth/authorize?x=1" });
    expect(parseSignInEscape(`nav;${b64("https://claude.ai/magic-link#ä")}`)).toEqual({ op: "nav", url: "https://claude.ai/magic-link#ä" });
    expect(parseSignInEscape("close;")).toEqual({ op: "close" });
    expect(parseSignInEscape(`hint;${b64("mathias.b@galawork.de")}`)).toEqual({ op: "hint", email: "mathias.b@galawork.de" });
    expect(parseSignInEscape("open;")).toBeNull();
    expect(parseSignInEscape("run;abcd")).toBeNull();
    expect(parseSignInEscape("open;not base64!")).toBeNull();
  });

  it("the terminal takes the escape out of the stream and hands it to the sign-in window", async () => {
    const { term } = fakeTerm();
    let handler: ((d: string) => boolean | Promise<boolean>) | null = null;
    let disposed = false;
    const withParser: TerminalLike = { ...term, parser: { registerOscHandler: (ident, cb) => (expect(ident).toBe(7771), (handler = cb), { dispose: () => void (disposed = true) }) } };
    const { backend } = fakeBackend();
    const seen: unknown[] = [];
    backend.signIn = async (r) => void seen.push(r);
    const ctrl = attachTerminal(withParser, backend, ["login", "work"], () => {});
    expect(handler!(`hint;${b64("me@example.com")}`)).toBe(true);
    expect(handler!(`open;${b64("https://claude.ai/oauth/authorize")}`)).toBe(true);
    expect(handler!("garbage")).toBe(true);
    await flush();
    expect(seen, "the address is not a window request; it rides along with the page").toEqual([{ op: "open", url: "https://claude.ai/oauth/authorize", email: "me@example.com" }]);
    await ctrl.dispose();
    expect(disposed).toBe(true);
  });

  it("a page the window refuses is said in the terminal, not swallowed", async () => {
    const { term, writes } = fakeTerm();
    let handler: ((d: string) => boolean | Promise<boolean>) | null = null;
    const withParser: TerminalLike = { ...term, parser: { registerOscHandler: (_i, cb) => ((handler = cb), { dispose: () => {} }) } };
    const { backend } = fakeBackend();
    backend.signIn = async () => {
      throw "not a sign-in page";
    };
    attachTerminal(withParser, backend, ["login", "work"], () => {});
    handler!(`open;${b64("https://example.com/")}`);
    await flush();
    expect(writes.join("")).toContain("could not open this page (not a sign-in page)");
  });
});

describe("OSC 52 clipboard escape (spike 0.5, road-to-one-bar 0.5)", () => {
  it("today the terminal registers OSC 7771 only: a program's clipboard-set reaches nothing", async () => {
    const clipboard = { writeText: vi.fn(async () => {}), readText: vi.fn(async () => "") };
    vi.stubGlobal("navigator", { clipboard });
    try {
      const { term, writes } = fakeTerm();
      const idents: number[] = [];
      const withParser: TerminalLike = { ...term, parser: { registerOscHandler: (ident) => (idents.push(ident), { dispose: () => {} }) } };
      const { backend, emit } = fakeBackend();
      attachTerminal(withParser, backend, ["chat"], () => {});
      await flush();
      const osc52 = `\x1b]52;c;${btoa("secret")}\x07`;
      emit({ kind: "data", data: osc52 });
      expect(idents, "no handler for 52; a handler would let a program write the clipboard").toEqual([7771]);
      expect(writes).toEqual([osc52]);
      expect(clipboard.writeText).not.toHaveBeenCalled();
      expect(clipboard.readText).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
