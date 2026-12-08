/**
 * The mic element on the pet: shown once the ear has spoken, never a control.
 * The pet window loads no app stylesheet, so it brings Tailwind's utilities
 * (without the base reset, which would restyle the pet) and the theme's tokens.
 */
import { createElement, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import "./voice.css";
import { useEarState, VoiceBadge } from "../voice/status.js";
import { loadAppearance, themeVars } from "../v3/adapter/appearance.js";

export function PetVoice({ style }: { style?: CSSProperties }) {
  const state = useEarState();
  if (!state) return null;
  return (
    <div className="as-ac" data-pet-voice="" style={style}>
      <VoiceBadge state={state} />
    </div>
  );
}

export function mountPetVoice(host: HTMLElement): () => void {
  const dark = typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;
  const { vars } = themeVars(loadAppearance(), dark);
  const root = createRoot(host);
  root.render(createElement(PetVoice, { style: vars as CSSProperties }));
  return () => root.unmount();
}
