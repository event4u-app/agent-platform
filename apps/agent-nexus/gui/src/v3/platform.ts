/** Windows, from the webview's user agent. `browser open` is refused there, so what rests on it is not offered. */
export const onWindows = (ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): boolean => /\bWindows\b/.test(ua);
