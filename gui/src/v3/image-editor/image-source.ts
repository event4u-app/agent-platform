/** Where an image the user attached comes from, as a data URL the preview and the editor can show:
 *  bytes the webview already has (pasted, picked), or a dropped path the app reads (`image_read`). */
import { invoke } from "@tauri-apps/api/core";

/** Bytes → base64, in chunks so a large screenshot does not overflow the call stack. Pure. */
export function base64Of(buf: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The type the first bytes name; PNG when unsure (the editor only re-encodes PNG). Pure. */
export function mediaTypeOf(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  return "image/png";
}

export const dataUrl = (mediaType: string, base64: string) => `data:${mediaType};base64,${base64}`;

/** A dropped image's data URL; rejects when it is not an image the app may read. */
export async function readImagePath(path: string): Promise<string> {
  const buf = new Uint8Array(await invoke<ArrayBuffer>("image_read", { path }));
  return dataUrl(mediaTypeOf(buf), base64Of(buf));
}

/** Bytes of a base64 string. Pure. */
export function bytesOf(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Saves an edited PNG (base64) where an agent in a terminal can read it; resolves to its absolute path. */
export async function saveEditedImage(png: string): Promise<string> {
  return invoke<string>("image_save", bytesOf(png));
}

/** Saves a copy the user keeps into their Downloads folder (never over another file) and shows it there;
 *  resolves to the path written. Only the stem of `name` is used. */
export async function exportEditedImage(png: string, name: string): Promise<string> {
  return invoke<string>("image_export", bytesOf(png), { headers: { "x-image-name": encodeURIComponent(name) } });
}

/** Puts an edited PNG (base64) on the clipboard as an image. */
export async function copyEditedImage(png: string): Promise<void> {
  const blob = new Blob([bytesOf(png) as Uint8Array<ArrayBuffer>], { type: "image/png" });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}
