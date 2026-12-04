/** The right-click menu of a link in the chat: copy it, open it in the default browser,
 *  open it with one of the installed browsers, or have a new session in the same folder
 *  look into it. Built on the window's own Menu and Anchored layer (../menus.tsx). */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AppWindow, Copy, ExternalLink, Search } from "lucide-react";

import { t } from "../../i18n/index.js";
import { Anchored, Menu, type MenuItem } from "../menus.js";
import { listBrowsers, type Browser } from "./browsers.js";

/** What a link can do beyond the browser: given by the window (`investigate`) and by the
 *  view that shows one session's chat (`sessionKey`, and `runCommand` where that chat can take a message). */
interface LinkContextValue {
  investigate?: (url: string, sessionKey: string) => void;
  sessionKey?: string;
  /** Asks this chat's agent to run a `! <command>` it suggested (the chat's play button). */
  runCommand?: (command: string) => void;
}

const LinkContext = createContext<LinkContextValue>({});

/** Adds to what the links inside can do; what it leaves out comes from further up. */
export function LinkScope({ investigate, sessionKey, runCommand, children }: LinkContextValue & { children: ReactNode }) {
  const up = useContext(LinkContext);
  // runCommand is never inherited: it belongs to the one chat that gave it.
  return <LinkContext.Provider value={{ investigate: investigate ?? up.investigate, sessionKey: sessionKey ?? up.sessionKey, runCommand }}>{children}</LinkContext.Provider>;
}

/** The play button's action here, or null where no chat takes the message. */
export function useRunCommand(): ((command: string) => void) | null {
  return useContext(LinkContext).runCommand ?? null;
}

/** The investigate action for a link here, or null where the link is not in a session's chat. */
export function useInvestigate(): ((url: string) => void) | null {
  const { investigate, sessionKey } = useContext(LinkContext);
  return investigate && sessionKey ? (url) => investigate(url, sessionKey) : null;
}

export type BrowserList = readonly Browser[] | "loading" | "failed";

export interface LinkMenuHandlers {
  copy: () => void;
  open: () => void;
  openWith: (id: string) => void;
  investigate: () => void;
  /** Opens the browsers submenu; `keyed`: from the keyboard, so it takes focus. */
  openSub: (keyed: boolean) => void;
}

/** The menu's rows and, while it is open, the browsers submenu's. Pure. */
export function linkMenu(s: { browsers: BrowserList; investigate: boolean; subOpen: boolean }, on: LinkMenuHandlers): { main: MenuItem[]; sub: MenuItem[] } {
  const main: MenuItem[] = [
    { id: "copy", label: t("ui.link.copy"), icon: <Copy />, onClick: on.copy },
    { id: "open", label: t("ui.link.open"), icon: <ExternalLink />, onClick: on.open },
    { id: "with", label: t("ui.link.openWith"), icon: <AppWindow />, sub: true, active: s.subOpen, onClick: () => on.openSub(false), onHover: () => on.openSub(false), onKeyOpen: () => on.openSub(true) },
    { divider: true, label: "" },
    s.investigate
      ? { id: "investigate", label: t("ui.link.investigate"), icon: <Search />, onClick: on.investigate }
      : { id: "investigate", label: t("ui.link.investigate"), icon: <Search />, disabled: true, why: t("ui.link.investigateUnavailable") },
  ];
  const sub: MenuItem[] =
    s.browsers === "loading"
      ? [{ id: "none", label: t("ui.link.browsersLoading"), disabled: true }]
      : s.browsers === "failed" || s.browsers.length === 0
        ? [{ id: "none", label: t("ui.link.noBrowsers"), disabled: true }]
        : s.browsers.map((b) => ({ id: `b:${b.id}`, label: b.name, onClick: () => on.openWith(b.id) }));
  return { main, sub: s.subOpen ? sub : [] };
}

/** Where a layer at screen point (x, y) goes: in the window shell's own pixels, portalled
 *  into the shell, as its other layers are (kit.tsx `inShell`); fixed where there is no shell. */
export function placeAt(el: Element, x: number, y: number): { shell: HTMLElement | null; left: number; top: number } {
  const shell = el.closest("[data-v3-shell]") as HTMLElement | null;
  const box = shell?.getBoundingClientRect();
  if (!shell || !box) return { shell: null, left: x, top: y };
  const k = shell.offsetWidth ? box.width / shell.offsetWidth || 1 : 1;
  return { shell, left: (x - box.left) / k, top: (y - box.top) / k };
}

/** The open menu of one link, at the point it was asked for. `act` runs a pick; the menu closes first. */
export function LinkMenu({ url, at, anchor, onClose, act }: { url: string; at: { x: number; y: number }; anchor: Element; onClose: () => void; act: { copy: () => void; open: () => void; openWith: (id: string) => void } }) {
  const investigate = useInvestigate();
  const [browsers, setBrowsers] = useState<BrowserList>("loading");
  const [sub, setSub] = useState(false);
  const [keyed, setKeyed] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    listBrowsers().then(
      (xs) => live && setBrowsers(xs),
      () => live && setBrowsers("failed"),
    );
    return () => {
      live = false;
    };
  }, []);
  const pick = (f: () => void) => () => (onClose(), f());
  const m = linkMenu(
    { browsers, investigate: !!investigate, subOpen: sub },
    {
      copy: pick(act.copy),
      open: pick(act.open),
      openWith: (id) => pick(() => act.openWith(id))(),
      investigate: pick(() => investigate?.(url)),
      openSub: (k) => (setKeyed(k), setSub(true)),
    },
  );
  const back = () => {
    setSub(false);
    wrap.current?.querySelector<HTMLElement>('[data-item="with"]')?.focus();
  };
  const p = placeAt(anchor, at.x, at.y);
  const layer = (
    <Anchored onClose={onClose} className={p.shell ? "absolute z-50" : "fixed z-50"} style={{ left: p.left, top: p.top }}>
      <div ref={wrap} className="flex items-start gap-1">
        <Menu label={t("ui.link.menu")} width={240} items={m.main} autoFocus />
        {sub && <Menu key="with" label={t("ui.link.openWith")} width={220} items={m.sub} autoFocus={keyed} onBack={back} />}
      </div>
    </Anchored>
  );
  return p.shell ? createPortal(layer, p.shell) : layer;
}
