/**
 * Text bound for a hosted terminal (clips contract C7). Pure.
 *
 * Every C0 control character except tab and line feed, DEL and every C1
 * control character is removed; `\r\n` and `\r` become `\n`. So no escape
 * sequence (nor an early end of a bracketed paste, `ESC [201~` or C1 `CSI`)
 * and no carriage return reaches the program behind the window.
 */
export function cleanForTerminal(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** Exactly the text `InputLeases.paste` sends: cleaned, final line feeds stripped. The outgoing guard checks this. */
export function pasteText(text: string): string {
  return cleanForTerminal(text).replace(/\n+$/, "");
}
