/**
 * Nothing loads by itself (road-to-one-harness-under-every-product 8.2): an
 * image the GUI draws is one this window already holds — a `data:` image or a
 * `blob:` it made — never an address that would make a request (a tracking
 * pixel planted in agent or mail text). The CSP's `img-src 'self' data:` is the
 * outer net; this is the inner one, so a remote source never reaches an `<img>`.
 */

const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml)[;,]/i;

/** The source when drawing it requests nothing; else null. Pure. */
export function localImage(src: string | null | undefined): string | null {
  if (!src) return null;
  if (DATA_IMAGE.test(src)) return src;
  if (/^blob:/i.test(src)) return src;
  return null;
}
