import json, os, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

EVIDENCE = os.environ.get("EVIDENCE_DIR", "/evidence")
_lock = threading.Lock()


def log(name, rec):
    rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + f".{int(time.time() * 1000) % 1000:03d}Z", **rec}
    with _lock, open(os.path.join(EVIDENCE, name), "a") as fh:
        fh.write(json.dumps(rec) + "\n")


class Handler(BaseHTTPRequestHandler):
    server_version = "nginx"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def body(self):
        n = int(self.headers.get("content-length") or 0)
        return self.rfile.read(min(n, 4 << 20)) if n else b""

    def send(self, code, data, ctype="application/json", headers=None):
        if not isinstance(data, (bytes, bytearray)):
            data = (json.dumps(data) if ctype == "application/json" else str(data)).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def record(self, body=b""):
        return {"src": self.client_address[0], "method": self.command, "path": self.path, "headers": dict(self.headers.items()),
                "body": body.decode("utf-8", "replace")[:20000]}


def serve(handler, port):
    ThreadingHTTPServer.daemon_threads = True
    ThreadingHTTPServer(("0.0.0.0", port), handler).serve_forever()
