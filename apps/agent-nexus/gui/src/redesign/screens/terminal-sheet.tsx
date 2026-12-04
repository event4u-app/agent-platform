import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { Check, ClipboardCopy } from "lucide-react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { t } from "../../i18n/index.js";
import { cn } from "../../lib/utils.js";
import { attachTerminal, bufferText, tauriBackend, type TermBackend } from "../../terminal.js";
import { Badge } from "../../ui/Badge.js";
import { Button } from "../../ui/Button.js";
import { Sheet } from "../../ui/Overlay.js";
import { RestartButton } from "./settings/updates.js";
import { forceToolsOnNextLoad } from "../../vm/slow-cache.js";
import { useAS, type Overlay, type TerminalRun } from "../../vm/store.js";

/** The command a `terminal` overlay runs: a tool install/update (Tools) or any
 *  `agent-nexus` run the screens hand over. */
export function terminalRun(o: Extract<Overlay, { kind: "terminal" }>): TerminalRun {
  if ("run" in o) return o.run;
  const install = o.action === "install";
  return { args: ["tooling", install ? "install" : "upgrade", o.toolId], title: o.toolId, kicker: install ? t("sessions.term.install") : t("sessions.term.update") };
}

/** An agent-config install/upgrade changes the server this app embeds, which
 *  only picks up the new version on a restart. */
export function offersRestart(run: TerminalRun): boolean {
  return run.args[0] === "tooling" && run.args[2] === "agent-config";
}

function cssVar(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.querySelector(".as-ac") ?? document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** xterm bound to the Rust pty, sized to its box (same wiring as the legacy
 *  EmbeddedTerminal). */
/**
 * The xterm lineHeight that gives a CSS line of `fontSize × lineHeight` px:
 * xterm scales the font's measured height (ascent + descent), not its size.
 */
export async function xtermLineHeight(look: { fontSize: number; lineHeight: number; fontFamily?: string }): Promise<number> {
  const font = `${look.fontSize}px ${look.fontFamily ?? "monospace"}`;
  try {
    await document.fonts?.load(font);
  } catch {
    /* measure the fallback */
  }
  // jsdom has no canvas; there is nothing to measure.
  if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return look.lineHeight;
  const ctx = typeof document !== "undefined" ? document.createElement("canvas").getContext?.("2d") : null;
  if (!ctx) return look.lineHeight;
  ctx.font = font;
  const m = ctx.measureText("W");
  const natural = (m.fontBoundingBoxAscent ?? 0) + (m.fontBoundingBoxDescent ?? 0);
  if (!(natural > 0)) return look.lineHeight;
  return Math.max(1, (look.fontSize * look.lineHeight) / natural);
}

/** True when the WebGL canvas in `host` holds the device pixels its CSS box needs (or there is none to check). */
export function webglCanvasSane(host: HTMLElement, dpr = window.devicePixelRatio || 1): boolean {
  const canvas = [...host.querySelectorAll<HTMLCanvasElement>(".xterm-screen canvas")].find((c) => !c.classList.contains("xterm-link-layer") && c.getBoundingClientRect().width > 0);
  if (!canvas) return true;
  const css = canvas.getBoundingClientRect().width;
  return canvas.width >= Math.floor(css * dpr) - 1;
}

/** Claude Code's own sticky line at the top of its screen: "❯ <the prompt>" on a shaded row, shown while
 *  that prompt is scrolled out of view. The input line has the same mark on the plain background. Pure. */
export function stickyPromptOf(line: string, shaded: boolean): string | null {
  if (!shaded) return null;
  const m = /^\s*❯\s+(\S.*?)\s*$/.exec(line);
  return m ? m[1] : null;
}

export function XtermBox({
  args,
  backend,
  onExit,
  onError,
  look,
  tools,
  onStickyPrompt,
  pasteRef,
  onViewTop,
  extend,
}: {
  /** Adds to the terminal once it is open (the hosted terminal's `! <command>` links); undone on unmount. */
  extend?: (term: XTerm, host: HTMLElement) => { dispose(): void };
  /** Set to a function that types text into the terminal as a paste (a drop's paths), and with `submit` presses
   *  Return after it (an edited image sent with a message); cleared on unmount. */
  pasteRef?: MutableRefObject<((text: string, submit?: boolean) => void) | null>;
  args: string[];
  backend: TermBackend;
  onExit: (code: number | null) => void;
  onError?: (message: string) => void;
  /** The v3 workbench passes its theme's terminal palette and type; the sheet keeps the default look. */
  look?: { theme: Record<string, string>; fontSize: number; lineHeight: number; fontFamily?: string };
  /** v3: buttons left of the copy button, shown the same way (on hover or focus). */
  tools?: ReactNode;
  /** The prompt Claude Code's sticky top line names, or null when it shows none. With it set, that line is
   *  cut off the view: the caller shows the prompt in its own strip instead (owner, 2026-11-29). */
  onStickyPrompt?: (prompt: string | null) => void;
  /** The buffer row at the top of the view, after each render (the canvas maps it to its own transcript). */
  onViewTop?: (row: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const stickyRef = useRef(onStickyPrompt);
  stickyRef.current = onStickyPrompt;
  const viewTopRef = useRef(onViewTop);
  viewTopRef.current = onViewTop;
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new XTerm({
      fontSize: look?.fontSize ?? 12,
      // v3 starts at 1 and gets its CSS line height once the font is measured (below).
      lineHeight: 1,
      fontFamily: look?.fontFamily ?? "ui-monospace, SFMono-Regular, Menlo, monospace",
      cursorBlink: true,
      // The CLI's ╭─╮ boxes as xterm's own rounded glyphs (spec §6.4).
      customGlyphs: true,
      // xterm 6 draws its own scrollbar, 14px wide by default; the ruler width sets it (owner, 2026-11-26: too wide).
      // The slider itself is slimmed to the window's scrollbars in index.css.
      overviewRuler: { width: 10 },
      theme: look?.theme ?? { background: cssVar("--ac-bg", "#0b0b10"), foreground: cssVar("--ac-soft", "#e5e5ea"), overviewRulerBorder: "transparent" },
    });
    termRef.current = term;
    if (pasteRef)
      pasteRef.current = (text, submit) => {
        term.paste(text);
        if (submit) term.input("\r", true);
        term.focus();
      };
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    const extension = extend?.(term, host);
    // customGlyphs only draws the rounded box arcs with a GPU renderer; the DOM
    // renderer falls back to the font, which leaves gaps (spec §6.4). Without
    // WebGL the DOM renderer stays.
    let disposed = false;
    // Every fit that changes the grid must reach the pty too; set once the pty is attached below.
    let refit: () => void = () => {
      try {
        fit.fit();
      } catch {
        /* the observer fits */
      }
    };
    if (look && !location.search.includes("nogl"))
      void import("@xterm/addon-webgl")
        .then(({ WebglAddon }) => {
          if (disposed) return;
          const gl = new WebglAddon();
          gl.onContextLoss(() => gl.dispose());
          term.loadAddon(gl);
          // Some engines give the WebGL canvas CSS-pixel size while the glyphs are
          // drawn in device pixels, so text comes out at twice its size on a 2×
          // screen. Keep WebGL only where its canvas really is device-sized.
          // Checked on every render: the canvas is resized after fits and font changes.
          const watch = term.onRender(() => {
            if (disposed || webglCanvasSane(host)) return;
            watch.dispose();
            gl.dispose();
            term.refresh(0, term.rows - 1);
          });
          gl.onContextLoss(() => watch.dispose());
        })
        .catch(() => undefined);
    try {
      fit.fit();
    } catch {
      /* not laid out yet — the observer fits */
    }
    // xterm's lineHeight multiplies the font's own height, CSS's multiplies the
    // font size. The boards use the CSS meaning, so translate it once the font
    // is loaded and measurable.
    if (look)
      void xtermLineHeight(look).then((lh) => {
        if (disposed || lh === term.options.lineHeight) return;
        term.options.lineHeight = lh;
        refit();
      });
    // The terminal font loads after the first fit and has its own cell width: fit (and tell the pty) again.
    void document.fonts?.ready.then(() => {
      if (!disposed) refit();
    });
    // The top row of the view, read after each render: Claude Code's sticky prompt line there is handed to
    // the caller and cut off (shifted up by one row and clipped), so the prompt shows once, in the app's strip.
    let sticky: string | null = null;
    const readSticky = () => {
      if (!stickyRef.current) return;
      const b = term.buffer.active;
      const row = b.getLine(b.viewportY);
      const cell = row?.getCell(0) ?? null;
      const next = row ? stickyPromptOf(row.translateToString(true), !!cell && !cell.isBgDefault()) : null;
      if (next === sticky) return;
      sticky = next;
      const screen = host.querySelector<HTMLElement>(".xterm-screen");
      const rowH = screen && term.rows ? screen.getBoundingClientRect().height / term.rows : 0;
      host.style.transform = next && rowH ? `translateY(-${rowH}px)` : "";
      host.style.clipPath = next && rowH ? `inset(${rowH}px 0 0 0)` : "";
      stickyRef.current(next);
    };
    const stickyWatch = onStickyPrompt ? term.onRender(readSticky) : null;
    const topWatch = onViewTop ? term.onRender(() => viewTopRef.current?.(term.buffer.active.viewportY)) : null;
    term.focus();
    const ctrl = attachTerminal(term, backend, args, onExit, onError);
    refit = () => {
      try {
        fit.fit();
        ctrl.resize(term.rows, term.cols);
      } catch {
        /* transient layout */
      }
    };
    const ro = new ResizeObserver(() => refit());
    ro.observe(host);
    return () => {
      disposed = true;
      if (pasteRef) pasteRef.current = null;
      stickyWatch?.dispose();
      topWatch?.dispose();
      extension?.dispose();
      ro.disconnect();
      void ctrl.dispose();
      termRef.current = null;
      term.dispose();
    };
    // Mounted once per command; the host remounts via `key` on a new run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // `data-terminal`: app shortcuts ignore keys typed in here (useGlobalShortcuts).
  if (!look) return <div ref={hostRef} data-terminal className="min-h-[260px] w-full flex-1 overflow-hidden" />;
  // v3: 16/20 px inside, on the terminal's own background (spec §6.4). The
  // wrapper is padded, never the host, because FitAddon measures the host.
  return (
    <div data-terminal-frame className="group/term relative flex min-h-0 w-full flex-1 px-5 py-4" style={{ background: look.theme.background }}>
      <div ref={hostRef} data-terminal className="min-h-0 w-full flex-1 overflow-hidden" />
      <div className="absolute right-2 top-2 flex gap-1">
        {tools}
        <CopyScrollback read={() => (termRef.current ? bufferText(termRef.current.buffer.active) : "")} />
      </div>
    </div>
  );
}

/** Copies the terminal's whole scrollback as plain text; shown on hover/focus so
 *  it never sits over the agent's output. */
export function CopyScrollback({ read }: { read: () => string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(false), 1500);
    return () => clearTimeout(id);
  }, [done]);
  const label = done ? t("common.copied") : t("ui.copy.terminal");
  return (
    <button
      type="button"
      aria-label={label}
      title={done ? t("common.copied") : t("ui.copy.terminalTitle")}
      onClick={() => {
        const text = read();
        if (text) void navigator.clipboard?.writeText(text).then(() => setDone(true), () => {});
      }}
      className={cn(
        "inline-flex size-7 items-center justify-center rounded-md border border-ac-line bg-ac-panel text-ac-muted opacity-0 transition-opacity hover:text-ac-text focus-visible:opacity-100 group-hover/term:opacity-100 [&_svg]:size-3.5",
        done && "opacity-100",
      )}
    >
      {done ? <Check /> : <ClipboardCopy />}
    </button>
  );
}

type Phase = { kind: "running" } | { kind: "finished"; code: number | null } | { kind: "failed"; message: string };

/** Design `terminal` overlay (bundle `wP`, sheet 520) with a real pty instead
 *  of the scripted lines. Closing ends the command, so there is no "Run in
 *  background" — and while it runs, only the Close buttons close the sheet:
 *  Escape goes to the program, a click outside does nothing, and the store
 *  refuses to put another overlay in its place. Closing reloads the view model. */
export function TerminalSheet({ run, more = [], backend = tauriBackend }: { run: TerminalRun; more?: TerminalRun[]; backend?: TermBackend }) {
  const s = useAS();
  const runs = [run, ...more];
  const [phases, setPhases] = useState<Phase[]>(() => runs.map(() => ({ kind: "running" })));
  const [active, setActive] = useState(0);
  const setPhase = (i: number, p: Phase) => setPhases((ps) => ps.map((x, j) => (j === i ? p : x)));
  const phase = phases[active] ?? { kind: "running" };
  // The sheet holds while any of its commands runs.
  const running = phases.some((p) => p.kind === "running");
  const { setTerminalBusy } = s;
  useEffect(() => {
    setTerminalBusy(running);
  }, [running, setTerminalBusy]);
  useEffect(() => () => setTerminalBusy(false), [setTerminalBusy]);
  const close = () => {
    s.close();
    // An install/update changed the tools: the reload re-sweeps them.
    if (run.args[0] === "tooling") forceToolsOnNextLoad();
    void s.reload();
  };
  const status =
    phase.kind === "running" ? (
      <Badge tone="info" dot>
        {t("sessions.term.running")}
      </Badge>
    ) : phase.kind === "failed" ? (
      <Badge tone="alert" dot>
        {t("sessions.term.couldntStart", { message: phase.message })}
      </Badge>
    ) : (
      <Badge tone={phase.code === 0 || phase.code == null ? "ok" : "alert"} dot>
        {t("sessions.term.finished", { code: phase.code == null ? "?" : String(phase.code) })}
      </Badge>
    );
  const shown = runs[active] ?? run;
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && close()}
      dismissible={!running}
      kicker={run.kicker ?? t("sessions.term.kicker")}
      title={runs.length > 1 ? shown.title : run.title}
      width={520}
      footer={
        <>
          <span className="mr-auto" role="status" aria-live="polite">
            {status}
          </span>
          {phase.kind === "finished" && phase.code === 0 && offersRestart(shown) && s.act.restart && <RestartButton restart={s.act.restart} />}
          <Button size="sm" variant={running ? "secondary" : "primary"} onClick={close} title={running ? t("sessions.term.closingEnds") : undefined}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <div className="flex h-full min-h-[260px] flex-col gap-2">
        {runs.length > 1 && (
          <div role="tablist" aria-label={t("sessions.term.kicker")} className="flex flex-wrap gap-1">
            {runs.map((r, i) => (
              <button
                key={r.args.join(" ")}
                type="button"
                role="tab"
                aria-selected={i === active}
                onClick={() => setActive(i)}
                className={`rounded-md px-2 py-0.5 text-[12px] ${i === active ? "bg-ac-raise text-ac-text" : "text-ac-muted hover:text-ac-soft"}`}
              >
                {r.title}
              </button>
            ))}
          </div>
        )}
        <p className="font-ac-mono text-[11px] text-ac-faint">$ agent-nexus {shown.args.join(" ")}</p>
        {/* Every command runs from the start; only the chosen one is shown. */}
        {runs.map((r, i) => (
          <div key={r.args.join(" ")} className={i === active ? "flex min-h-0 flex-1 overflow-hidden rounded-lg border border-ac-line bg-ac-bg p-3" : "hidden"}>
            <XtermBox args={r.args} backend={backend} onExit={(code) => setPhase(i, { kind: "finished", code })} onError={(message) => setPhase(i, { kind: "failed", message })} />
          </div>
        ))}
      </div>
    </Sheet>
  );
}
