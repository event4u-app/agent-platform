// Waiting on a real tmux pane in a test: the program in it starts as fast as the machine allows,
// so a test waits for what it needs on the screen, never for a number of tries.

const nap = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The last screen `read` returned once `ok` held, or once `ms` ran out (the caller asserts on it). */
export function waitForScreen(read: () => string | null | undefined, ok: (screen: string) => boolean, ms = 20_000): string {
  const end = Date.now() + ms;
  for (;;) {
    const screen = read() ?? "";
    if (ok(screen) || Date.now() >= end) return screen;
    nap(50);
  }
}
