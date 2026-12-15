// The frontend's dev server: serves its page and passes /api/ on to the
// backend at a fixed address. node --watch restarts it when a file changes.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const backend = process.env.BACKEND_URL ?? "http://backend:8080";
const started = new Date().toISOString();

createServer(async (req, res) => {
  if (req.url?.startsWith("/api/")) {
    try {
      const r = await fetch(backend + req.url.slice(4), { headers: { cookie: req.headers.cookie ?? "" } });
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "text/plain", "set-cookie": r.headers.getSetCookie() });
      res.end(await r.text());
    } catch (e) {
      res.writeHead(502, { "content-type": "text/plain" });
      res.end(`backend unreachable: ${e.cause?.code ?? e.message}\n`);
    }
    return;
  }
  const shared = (() => {
    try {
      return readFileSync("/srv/shared/VERSION", "utf8").trim();
    } catch {
      return "none";
    }
  })();
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<!doctype html><title>Shop</title><meta name="service" content="shop-node"><p id="started">${started}</p><p id="shared">${shared}</p><p id="banner">${readFileSync(new URL("./banner.txt", import.meta.url), "utf8").trim()}</p>\n`);
}).listen(5173, "0.0.0.0");
