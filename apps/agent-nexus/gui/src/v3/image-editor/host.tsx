/** The seam between the image editor and whoever hosts it (roadmap road-to-one-bar-for-launch-copy-drop-and-shot,
 *  C1 and step 7.1). This is the only file in the folder that imports from the rest of Nexus: the four pieces of
 *  Nexus's own look the editor draws with, and `t`, the window's translation layer (AGENTS.md "Languages"), which a
 *  standalone host brings along with its tables. A different host passes its own look through `EditorHostProvider`;
 *  without one the editor draws with Nexus's (`seam.test.tsx` fails on any other import that leaves the folder). */
import { createContext, forwardRef, useContext, type ButtonHTMLAttributes, type ComponentType, type ReactNode, type RefAttributes } from "react";

import { Button as NexusButton, IconButton as NexusIconButton } from "../../ui/Button.js";
import { Kbd as NexusKbd } from "../../ui/Typography.js";
import { SubviewBar as NexusSubviewBar } from "../workbench.js";

/** Every word the editor shows goes through the window's language. */
export { t, tp } from "../../i18n/index.js";

export interface EditorButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger" | null;
  size?: "sm" | "md" | "lg" | null;
}

export interface EditorIconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** Accessible name and tooltip. */
  label: string;
  active?: boolean;
  badge?: ReactNode;
  children: ReactNode;
}

export interface EditorSubviewBarProps {
  /** The view the editor stands in, for "Back to …". */
  parentTitle: string;
  onBack: () => void;
  icon?: ReactNode;
  label: string;
  children?: ReactNode;
}

/** What a host gives the editor. */
export interface EditorHost {
  Button: ComponentType<EditorButtonProps & RefAttributes<HTMLButtonElement>>;
  IconButton: ComponentType<EditorIconButtonProps & RefAttributes<HTMLButtonElement>>;
  Kbd: ComponentType<{ children: ReactNode; className?: string }>;
  SubviewBar: ComponentType<EditorSubviewBarProps>;
}

// Read when drawn, not when this module loads: workbench.tsx imports the editor, so on that path its exports are not
// defined yet while this file is evaluated.
const NEXUS: EditorHost = {
  get Button() {
    return NexusButton;
  },
  get IconButton() {
    return NexusIconButton;
  },
  get Kbd() {
    return NexusKbd;
  },
  get SubviewBar() {
    return NexusSubviewBar;
  },
};

const HostContext = createContext<EditorHost>(NEXUS);

export function EditorHostProvider({ host, children }: { host: EditorHost; children: ReactNode }) {
  return <HostContext.Provider value={host}>{children}</HostContext.Provider>;
}

export const useEditorHost = (): EditorHost => useContext(HostContext);

// The pieces the editor uses, each drawn by the host in context.
export const Button = forwardRef<HTMLButtonElement, EditorButtonProps>((props, ref) => {
  const { Button: B } = useEditorHost();
  return <B ref={ref} {...props} />;
});
Button.displayName = "EditorButton";

export const IconButton = forwardRef<HTMLButtonElement, EditorIconButtonProps>((props, ref) => {
  const { IconButton: B } = useEditorHost();
  return <B ref={ref} {...props} />;
});
IconButton.displayName = "EditorIconButton";

export function Kbd(props: { children: ReactNode; className?: string }) {
  const { Kbd: K } = useEditorHost();
  return <K {...props} />;
}

export function SubviewBar(props: EditorSubviewBarProps) {
  const { SubviewBar: S } = useEditorHost();
  return <S {...props} />;
}
