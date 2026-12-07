/**
 * The read-only viewer in the main tab (road-to-a-project-tree-that-keeps-its-references 1.3).
 * Text as text, Markdown through the chat's renderer (fixed components; nothing from the file
 * becomes an element or an attribute), PNG/JPEG/GIF/WebP/BMP/AVIF as a `data:` image. Nothing runs:
 * HTML, SVG and scripts are shown as their text. Editing is "Open in…".
 */

import { useCallback, useEffect, useState } from "react";
import { ClipboardCopy, ExternalLink, FileText, FolderOpen, RefreshCw } from "lucide-react";

import { cn } from "../lib/utils.js";
import { Button, IconButton } from "../ui/Button.js";
import { Segmented } from "../ui/Segmented.js";
import { t, tp } from "../i18n/index.js";
import type * as ipc from "../ipc.js";
import { isFileRefusal } from "../ipc.js";
import { Markdown } from "./markdown/Markdown.js";
import { localImage } from "./local-image.js";
import { Anchored, Menu } from "./menus.js";
import type { OpenTarget } from "./settings.js";
import { absolute, refusalText } from "./files-tree.js";

/** What a file is drawn as, from its name. Pure. */
export function viewKind(path: string): "markdown" | "image" | "text" {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  if (["md", "markdown", "mdown", "mkd"].includes(ext)) return "markdown";
  if (IMAGE_TYPE[ext]) return "image";
  return "text";
}

/** Raster images only: an SVG can carry script, so it is shown as text. */
const IMAGE_TYPE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", avif: "image/avif" };
const MAX_IMAGE = 16 * 1024 * 1024;

export interface FileViewProps {
  root: string;
  path: string;
  read: (root: string, path: string, maxBytes?: number) => Promise<ipc.FileReadJson | ipc.FileRefusal>;
  targets: OpenTarget[];
  defaultTarget: string | null;
  on: { open: (target: ipc.FileOpenTarget) => void; copy: (text: string) => void };
  /** 1-based line to scroll to and mark (a reference opened it); `seq` makes a second open of the same line scroll again. */
  line?: number;
  seq?: number;
}

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "file"; r: ipc.FileReadJson; image: string | null };

export function FileView({ root, path, read, targets, defaultTarget, on, line, seq }: FileViewProps) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [full, setFull] = useState(false);
  const [source, setSource] = useState(line != null);
  const [menu, setMenu] = useState(false);
  const kind = viewKind(path);
  const load = useCallback(async () => {
    try {
      const r = await read(root, path, kind === "image" || full ? MAX_IMAGE : undefined);
      if (isFileRefusal(r)) return setState({ kind: "error", message: refusalText(r) });
      const image = kind === "image" && !r.secret && !r.truncated && r.encoding === "base64" && r.content ? localImage(`data:${IMAGE_TYPE[path.slice(path.lastIndexOf(".") + 1).toLowerCase()]};base64,${r.content}`) : null;
      setState({ kind: "file", r, image });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message.split("\n")[0]! : String(e) });
    }
  }, [read, root, path, kind, full]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    if (line != null) setSource(true);
  }, [line, seq]);
  useEffect(() => {
    if (line == null || state.kind !== "file") return;
    document.querySelector<HTMLElement>("[data-line-mark]")?.scrollIntoView?.({ block: "center" });
  }, [line, seq, state]);

  const editors = targets.filter((g) => g.installed && g.kind === "editor");
  const def = editors.find((g) => g.target === defaultTarget) ?? editors[0] ?? null;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const body = (() => {
    if (state.kind === "loading") return <p className="p-4 text-[12.5px] text-ac-muted">{t("files.view.loading")}</p>;
    if (state.kind === "error") return <p role="alert" className="p-4 text-[12.5px] text-ac-alert-text">{state.message}</p>;
    const r = state.r;
    if (r.secret) return <p className="p-4 text-[12.5px] text-ac-muted">{t("files.view.secret")}</p>;
    if (state.image) return <div className="flex min-h-0 flex-1 items-start justify-center overflow-auto p-4"><img src={state.image} alt={name} className="max-w-full" /></div>;
    if (r.binary || r.encoding !== "utf8" || r.content == null) return <p className="p-4 text-[12.5px] text-ac-muted">{t("files.view.binary", { size: r.size })}</p>;
    return (
      <div className="min-h-0 flex-1 overflow-auto">
        {r.truncated && (
          <p role="note" className="flex items-center gap-2 border-b border-ac-line bg-ac-raise px-4 py-1 text-[11.5px] text-ac-muted">
            <span className="flex-1">{t("files.view.truncated", { size: r.size })}</span>
            {!full && (
              <Button size="sm" variant="ghost" onClick={() => setFull(true)}>
                {t("files.view.showAll")}
              </Button>
            )}
          </p>
        )}
        {kind === "markdown" && !source ? (
          <div data-file-markdown="" className="px-6 py-4 text-[13px] text-ac-text">
            <Markdown source={r.content} />
          </div>
        ) : (
          <pre data-file-text="" className="whitespace-pre-wrap break-words px-4 py-3 font-ac-mono text-[12px] leading-[1.55] text-ac-text">
            {line == null
              ? r.content
              : r.content.split(/\r?\n/).map((text, i) => (
                  <span key={i} data-line={i + 1} data-line-mark={i + 1 === line ? "" : undefined} className={cn("block min-h-[1.55em]", i + 1 === line && "bg-ac-warn-tint")}>
                    {text}
                  </span>
                ))}
          </pre>
        )}
      </div>
    );
  })();

  return (
    <section aria-label={t("files.view.label", { name })} data-file-view="" className="relative flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 overflow-hidden border-b border-ac-line bg-ac-panel px-3">
        <FileText className="size-3.5 shrink-0 text-ac-muted" aria-hidden />
        <span className="min-w-0 truncate text-[12.5px] font-medium text-ac-text" title={absolute(root, path)}>
          {path}
        </span>
        <span className="shrink-0 rounded-full border border-ac-line2 px-1.5 text-[10.5px] text-ac-muted">{t("files.view.readOnly")}</span>
        {state.kind === "file" && state.r.size > 0 && <span className="shrink-0 text-[11px] text-ac-muted">{tp("files.view.bytes", state.r.size)}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {kind === "markdown" && (
            <Segmented label={t("files.view.show")} size="xs" dense value={source ? "source" : "rendered"} onChange={(v) => setSource(v === "source")} options={[{ value: "rendered", label: t("files.view.rendered") }, { value: "source", label: t("files.view.source") }]} />
          )}
          <IconButton label={t("files.refresh")} className="size-7" onClick={() => void load()}>
            <RefreshCw />
          </IconButton>
          <IconButton label={t("files.menu.copyPath")} className="size-7" onClick={() => on.copy(absolute(root, path))}>
            <ClipboardCopy />
          </IconButton>
          <IconButton label={t("files.menu.reveal", { app: targets.find((g) => g.target === "finder")?.label ?? t("files.menu.fileManager") })} className="size-7" onClick={() => on.open("finder")}>
            <FolderOpen />
          </IconButton>
          <Button size="sm" variant="ghost" data-popover-trigger="" aria-expanded={menu} disabled={!def} title={def ? t("files.view.openInWhy") : t("files.menu.noEditor")} onClick={() => setMenu((m) => !m)}>
            <ExternalLink className="size-3.5" /> {t("files.menu.openIn")}
          </Button>
        </span>
      </div>
      {menu && (
        <Anchored className="absolute right-3 top-11 z-50" onClose={() => setMenu(false)}>
          <Menu label={t("files.menu.openIn")} width={220} autoFocus items={editors.map((g) => ({ id: g.target, label: g.label, hint: g.target === def?.target ? t("files.view.default") : undefined, onClick: () => (setMenu(false), on.open(g.target as ipc.FileOpenTarget)) }))} />
        </Anchored>
      )}
      <div className={cn("flex min-h-0 flex-1 flex-col bg-ac-bg")}>{body}</div>
    </section>
  );
}
