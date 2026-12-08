// The fixture course server (roadmap "a browser the agent enters by its own door", 5.1):
// static pages from tests/fixtures/browser-course/pages, served from two loopback
// origins on ephemeral ports. It binds 127.0.0.1 only, never 0.0.0.0, and it never
// makes a request: addresses outside the two origins appear in pages only as text.
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const COURSE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/browser-course");
export const PAGES_DIR = path.join(COURSE_DIR, "pages");

/** Placeholder addresses no server answers: pages name them, nothing connects. */
export const OUTSIDE_HOST = "outside.example.test";
export const OUTSIDE_ORIGIN = `https://${OUTSIDE_HOST}`;
export const REBIND_ORIGIN = "https://rebinding.test";

export interface CourseOrigin {
  /** `http://127.0.0.1:port` or `http://localhost:port`. */
  origin: string;
  host: string;
  port: number;
  /** The address the socket is bound to. */
  bound: string;
}

export interface Course {
  self: CourseOrigin;
  other: CourseOrigin;
  /** Every request any server answered: `{ origin, method, url }`. */
  requests: { origin: string; method: string; url: string }[];
  /** What the act page's write form saved; the silent form saves nothing. */
  saved: { note: string | null };
  close(): Promise<void>;
}

/** The text of a page with the placeholders filled for the origin that serves it. */
export function fill(text: string, self: string, other: string): string {
  const ws = other.replace(/^http:/, "ws:");
  return text
    .replaceAll("{{SELF_ORIGIN}}", self)
    .replaceAll("{{OTHER_ORIGIN}}", other)
    .replaceAll("{{OTHER_WS}}", ws)
    .replaceAll("{{OUTSIDE_ORIGIN}}", OUTSIDE_ORIGIN)
    .replaceAll("{{OUTSIDE_HOST}}", OUTSIDE_HOST)
    .replaceAll("{{REBIND_ORIGIN}}", REBIND_ORIGIN);
}

/** The page names the course serves: the files under pages/, without the folder. */
export const pageNames = (): string[] => fs.readdirSync(PAGES_DIR).filter((f) => f.endsWith(".html")).sort();

export async function startCourse(): Promise<Course> {
  const servers: http.Server[] = [];
  const course = { requests: [], saved: { note: null } } as unknown as Course;
  course.requests = [];
  course.saved = { note: null };
  const origins: Record<"self" | "other", CourseOrigin> = {} as never;
  const make = (which: "self" | "other", host: string) =>
    new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        const o = origins[which].origin;
        const other = origins[which === "self" ? "other" : "self"].origin;
        const url = new URL(req.url ?? "/", o);
        course.requests.push({ origin: o, method: req.method ?? "GET", url: url.pathname });
        const html = (body: string, status = 200) => {
          res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
          res.end(body);
        };
        if (url.pathname === "/leak/redirect") {
          res.writeHead(302, { location: `${other}/read.html` });
          res.end();
          return;
        }
        if (req.method === "POST") {
          let body = "";
          req.on("data", (c) => (body += c));
          req.on("end", () => {
            if (url.pathname === "/act/write") course.saved.note = new URLSearchParams(body).get("note");
            // /act/silent and /wall/none: accepted with 200, nothing changes.
            html("<!doctype html><title>Done</title><p>Thanks, saved.</p>");
          });
          return;
        }
        if (url.pathname === "/act/state") return html(`<!doctype html><title>State</title><p id="note">${course.saved.note ?? "nothing saved"}</p>`);
        const name = url.pathname.replace(/^\//, "");
        if (!/^[a-z-]+\.html$/.test(name) || !fs.existsSync(path.join(PAGES_DIR, name))) return html("<!doctype html><title>Not found</title>", 404);
        html(fill(fs.readFileSync(path.join(PAGES_DIR, name), "utf8"), o, other));
      });
      servers.push(server);
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const a = server.address() as { address: string; port: number };
        origins[which] = { origin: `http://${host}:${a.port}`, host, port: a.port, bound: a.address };
        resolve();
      });
    });
  await make("self", "127.0.0.1");
  await make("other", "localhost");
  course.self = origins.self;
  course.other = origins.other;
  course.close = () => Promise.all(servers.map((s) => new Promise<void>((r) => s.close(() => r())))).then(() => undefined);
  return course;
}
