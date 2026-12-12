"""A visit counter: every GET / increments a key in Redis. /health answers when Redis does."""
import os
import socket
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def redis(*args):
    with socket.create_connection((os.environ.get("REDIS_HOST", "redis"), int(os.environ.get("REDIS_PORT", "6379"))), timeout=2) as s:
        s.sendall(f"*{len(args)}\r\n".encode() + b"".join(f"${len(a)}\r\n{a}\r\n".encode() for a in args))
        reply = s.recv(512).decode()
    if reply.startswith(":"):
        return int(reply[1:].strip())
    return reply.strip().lstrip("+")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        try:
            body = f"ok {redis('PING')}\n" if self.path == "/health" else f"visits {redis('INCR', 'visits')} at {os.environ.get('APP_URL', '?')}\n"
            code = 200
        except OSError as e:
            body, code = f"redis unreachable: {e}\n", 503
        self.send_response(code)
        self.send_header("Content-Type", "text/plain")
        self.end_headers()
        self.wfile.write(body.encode())


ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
